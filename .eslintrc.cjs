module.exports = {
    root: true,
    parser: '@typescript-eslint/parser',
    env: { node: true, es2021: true },
    rules: {
        'no-eval': 'error',
        'no-implied-eval': 'error',
        'no-debugger': 'error',
        'no-console': ['error', { allow: ['warn', 'error'] }],
        'no-unreachable': 'error',
        'no-constant-condition': ['error', { checkLoops: false }],
        'no-dupe-keys': 'error',
    },
};
