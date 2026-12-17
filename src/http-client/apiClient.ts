// src/http-client/apiClient.ts

import axios, { AxiosRequestConfig, AxiosError } from 'axios';
import { sessionManager } from './sessionManager.js';
import { SessionError, ErrorType } from './types.js';
import { SESSION_INVALID_PATTERNS, API_CONSTANTS, POOL_CONFIG } from './constants.js';

/**
 * ApiClient 类
 * 统一的 API 请求客户端,替代旧的 make12306Request 函数
 */
class ApiClient {
    private concurrentRequests: number = 0;
    private readonly maxConcurrentRequests = API_CONSTANTS.MAX_CONCURRENT_REQUESTS;

    /**
     * 统一的 GET 方法
     * @param url 请求URL
     * @param params URL查询参数
     * @param config 额外的axios配置
     * @returns 响应数据
     */
    public async get<T>(
        url: string | URL,
        params?: URLSearchParams,
        config?: Partial<AxiosRequestConfig>,
    ): Promise<T> {
        // 并发控制
        await this.waitForSlot();

        try {
            return await this._executeRequest<T>(url, params, config);
        } finally {
            this.concurrentRequests--;
        }
    }

    /**
     * 等待请求槽位
     */
    private async waitForSlot(): Promise<void> {
        while (this.concurrentRequests >= this.maxConcurrentRequests) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        this.concurrentRequests++;
    }

    /**
     * 执行实际的HTTP请求
     */
    private async _executeRequest<T>(
        url: string | URL,
        params?: URLSearchParams,
        additionalConfig?: Partial<AxiosRequestConfig>,
    ): Promise<T> {
        const fullUrl = url.toString();
        for (let attempt = 1; ; attempt++) {
            const session = await sessionManager.getSession();
            let invalidated = false;
            try {
                const credentials = session.getCredentials();
                const response = await axios.get<T>(fullUrl, {
                    timeout: API_CONSTANTS.TIMEOUT,
                    maxContentLength: 8 * 1024 * 1024,
                    ...additionalConfig,
                    params,
                    headers: {
                        Cookie: this.formatCookies(credentials.cookies),
                        'User-Agent': credentials.userAgent,
                        ...additionalConfig?.headers,
                    },
                });
                session.resetErrorCount();
                return response.data;
            } catch (error) {
                const type = this.classifyError(error);
                if (type === ErrorType.SESSION_INVALID) {
                    invalidated = true;
                    sessionManager.invalidateSession(session.id);
                }
                if (
                    attempt >= POOL_CONFIG.maxRetries ||
                    ![ErrorType.NETWORK_ERROR, ErrorType.SESSION_INVALID].includes(type)
                ) {
                    throw this.wrapError(error, type);
                }
            } finally {
                if (!invalidated) sessionManager.releaseSession(session.id);
            }
            // Back off without holding a pool connection.
            await new Promise((resolve) => setTimeout(resolve, POOL_CONFIG.retryDelay * attempt));
        }
    }

    /**
     * 格式化 Cookie 对象为字符串
     */
    private formatCookies(cookies: Record<string, string>): string {
        return Object.entries(cookies)
            .map(([key, value]) => `${key}=${value}`)
            .join('; ');
    }

    /**
     * 分类错误类型
     */
    private classifyError(error: unknown): ErrorType {
        if (!axios.isAxiosError(error)) {
            return ErrorType.UNKNOWN;
        }

        const axiosError = error as AxiosError;

        if (axiosError.response?.status === 429 || axiosError.response?.status === 503)
            return ErrorType.RATE_LIMIT;
        // 检查响应体中的错误信息
        if (axiosError.response?.data) {
            const data = axiosError.response.data as any;

            if (typeof data === 'object') {
                const messages = String(data.messages || data.message || '');
                const errorMsg = String(data.errorMsg || '');
                const combinedMsg = `${messages} ${errorMsg}`.toLowerCase();

                // 检查是否包含会话失效的关键词
                if (
                    SESSION_INVALID_PATTERNS.some((pattern) =>
                        combinedMsg.includes(pattern.toLowerCase()),
                    )
                ) {
                    return ErrorType.SESSION_INVALID;
                }

                // 检查HTTP状态码
                if (
                    axiosError.response?.status === 401 ||
                    axiosError.response?.status === 403 ||
                    data.httpstatus === 401
                ) {
                    return ErrorType.SESSION_INVALID;
                }
            }
        }

        // 检查是否为网络错误
        if (
            axiosError.code === 'ECONNABORTED' ||
            axiosError.code === 'ETIMEDOUT' ||
            axiosError.code === 'ENOTFOUND' ||
            axiosError.code === 'ECONNREFUSED'
        ) {
            return ErrorType.NETWORK_ERROR;
        }

        return ErrorType.UNKNOWN;
    }

    /**
     * 包装错误为SessionError
     */
    private wrapError(error: unknown, type: ErrorType): SessionError {
        if (error instanceof SessionError) {
            return error;
        }

        let message = 'Request failed';
        if (axios.isAxiosError(error)) {
            message = error.message;
        } else if (error instanceof Error) {
            message = error.message;
        }

        return new SessionError(type, message, error);
    }
}

// 导出单例实例
export const apiClient = new ApiClient();
