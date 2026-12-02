/**
 * 跨标签页事务串行化。
 *
 * 同一浏览器的多个标签页共享 localStorage：签发的「读最新状态 → 校验底种 →
 * 整单写入」必须跨标签页互斥，否则两个标签页同时提交可能都通过校验后各自扣袋。
 * 优先使用 Web Locks（Chromium/Firefox/Safari 现代版本均支持）；
 * 不可用时退化为标签页内 Promise 队列（同页双击仍串行，跨页由存储事件 +
 * 每次事务内重读兜底，配合 runId 唯一凭证保证不重复扣袋）。
 */

export const WORKSPACE_LOCK = 'seed-neighbor-workspace-commit-v2'

let tail: Promise<unknown> = Promise.resolve()

export function withTransaction<T>(task: () => T | Promise<T>): Promise<T> {
  const run = tail.then(() => acquireLock(task))
  // 队列链自身不能因为业务校验失败而中断后续事务。
  tail = run.then(() => undefined, () => undefined)
  return run
}

function acquireLock<T>(task: () => T | Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (locks && typeof locks.request === 'function') {
    return Promise.resolve(locks.request(WORKSPACE_LOCK, { mode: 'exclusive' }, () => Promise.resolve().then(task)))
  }
  return Promise.resolve().then(task)
}
