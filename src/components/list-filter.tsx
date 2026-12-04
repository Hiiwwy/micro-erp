import Link from "next/link";

export function matchList(query: string, ...values: (string | null | undefined)[]) {
  const search = query.trim().toLocaleLowerCase("zh-CN");
  return !search || values.some((value) => value?.toLocaleLowerCase("zh-CN").includes(search));
}

export function ListFilter({ path, query, label }: { path: string; query: string; label: string }) {
  return <form className="filter table-filter" action={path} role="search">
    <input type="search" name="q" aria-label={label} placeholder={label} defaultValue={query} maxLength={120} />
    <button className="button secondary">筛选</button>
    {query && <Link className="text-link" href={path}>清除</Link>}
  </form>;
}
