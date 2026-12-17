// 单元测试示例 (可选)
// 如需使用，请安装: npm install --save-dev jest @types/jest ts-jest

// tests/http-client/session.test.ts
import { Session } from '../../src/http-client/session';
import { SessionState } from '../../src/http-client/types';

describe('Session', () => {
    let session: Session;

    beforeEach(() => {
        session = new Session({
            cookies: { test: 'cookie' },
            userAgent: 'TestUA',
        });
    });

    test('should create session with AVAILABLE state', () => {
        expect(session.state).toBe(SessionState.AVAILABLE);
        expect(session.id).toBeDefined();
    });

    test('should transition to IN_USE when used', () => {
        session.use();
        expect(session.state).toBe(SessionState.IN_USE);
    });

    test('should transition back to AVAILABLE when released', () => {
        session.use();
        session.release();
        expect(session.state).toBe(SessionState.AVAILABLE);
    });

    test('should transition to INVALID when invalidated', () => {
        session.invalidate();
        expect(session.state).toBe(SessionState.INVALID);
    });

    test('should detect stale sessions', () => {
        const staleSession = new Session({
            cookies: { test: 'cookie' },
            userAgent: 'TestUA',
        });

        // 手动设置创建时间为1小时前
        staleSession.createdAt = Date.now() - 60 * 60 * 1000;

        expect(staleSession.isStale(30 * 60 * 1000)).toBe(true);
    });

    test('should return credentials', () => {
        const creds = session.getCredentials();
        expect(creds.cookies).toEqual({ test: 'cookie' });
        expect(creds.userAgent).toBe('TestUA');
    });
});

// tests/http-client/sessionManager.test.ts
import { sessionManager } from '../../src/http-client/sessionManager';
import axios from 'axios';
import { POOL_CONFIG } from '../../src/http-client/constants';
import { apiClient } from '../../src/http-client/apiClient';
jest.mock('axios', () => ({ get: jest.fn(), isAxiosError: () => false }));
const get = jest.mocked(axios.get);
describe('SessionManager', () => {
    beforeAll(async () => {
        get.mockResolvedValue({
            data: "var CLeftTicketUrl = 'leftTicket/queryG';",
            headers: { 'set-cookie': ['test=a=b; Path=/'] },
        });
        await sessionManager.initialize();
    });

    afterAll(() => {
        sessionManager.cleanup();
    });

    test('should be singleton', () => {
        const instance1 = sessionManager;
        const instance2 = sessionManager;
        expect(instance1).toBe(instance2);
    });

    test('should get available session', async () => {
        const session = await sessionManager.getSession();
        expect(session).toBeDefined();
        expect(session.state).toBe(SessionState.IN_USE);

        // 清理
        sessionManager.releaseSession(session.id);
    });

    test('should release session correctly', async () => {
        const session = await sessionManager.getSession();
        const sessionId = session.id;

        sessionManager.releaseSession(sessionId);

        const status = sessionManager.getPoolStatus();
        expect(status.available).toBeGreaterThan(0);
    });

    test('should invalidate session correctly', async () => {
        const session = await sessionManager.getSession();
        const sessionId = session.id;

        sessionManager.invalidateSession(sessionId);

        const status = sessionManager.getPoolStatus();
        expect(status.total).toBeGreaterThan(0);
    });

    test('queues when full and reuses a released slot', async () => {
        const held = [];
        for (let i = 0; i < POOL_CONFIG.maxSize; i++) held.push(await sessionManager.getSession());
        const pending = sessionManager.getSession();
        expect(sessionManager.getHealthStatus().pendingRequests).toBe(1);
        sessionManager.releaseSession(held[0].id);
        expect((await pending).id).toEqual(held[0].id);
        held.forEach((x) => sessionManager.releaseSession(x.id));
    });
    test('timeout removes queued entry', async () => {
        jest.useFakeTimers();
        try {
            const held = [];
            for (let i = 0; i < POOL_CONFIG.maxSize; i++)
                held.push(await sessionManager.getSession());
            const failure = expect(sessionManager.getSession()).rejects.toThrow('Timeout');
            await jest.advanceTimersByTimeAsync(30001);
            await failure;
            expect(sessionManager.getHealthStatus().pendingRequests).toBe(0);
            held.forEach((s) => sessionManager.releaseSession(s.id));
        } finally {
            jest.useRealTimers();
        }
    });
    test('forwards query and releases session', async () => {
        const params = new URLSearchParams({ a: '1' });
        get.mockResolvedValueOnce({ data: 'ok' });
        expect(await apiClient.get('https://example.invalid/', params)).toBe('ok');
        expect(get).toHaveBeenLastCalledWith(
            'https://example.invalid/',
            expect.objectContaining({
                params,
                headers: expect.objectContaining({ Cookie: 'test=a=b' }),
            }),
        );
        expect(sessionManager.getPoolStatus().inUse).toBe(0);
    });
    test('failure releases session without retrying permanent errors', async () => {
        const n = get.mock.calls.length;
        get.mockRejectedValueOnce(new Error('rejected'));
        await expect(apiClient.get('https://example.invalid/')).rejects.toThrow('rejected');
        expect(get.mock.calls.length).toBe(n + 1);
        expect(sessionManager.getPoolStatus().inUse).toBe(0);
    });
    test('should get pool status', () => {
        const status = sessionManager.getPoolStatus();

        expect(status.total).toBeGreaterThanOrEqual(0);
        expect(status.available).toBeGreaterThanOrEqual(0);
        expect(status.inUse).toBeGreaterThanOrEqual(0);
        expect(status.invalid).toBeGreaterThanOrEqual(0);

        expect(status.available + status.inUse + status.invalid).toBe(status.total);
    });
});
