"use client";

export default function WorkspaceError({ reset }: { reset: () => void }) {
  return <main className="content"><div className="panel panel-body stack">
    <h1>暂时无法读取账套</h1>
    <p className="subtle">请确认数据目录可访问且已执行数据库迁移，再重试。</p>
    <button type="button" onClick={reset} className="button primary">重试</button>
  </div></main>;
}
