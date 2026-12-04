"use client";

import { Dialog } from "radix-ui";
import { Search, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { SearchHit } from "@/modules/search";

type SearchState = { status: "idle" | "loading" | "done" | "error"; hits: SearchHit[] };

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<SearchState>({ status: "idle", hits: [] });

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "k" || (!event.metaKey && !event.ctrlKey)) return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  useEffect(() => {
    const value = query.trim();
    if (!open || !value) return;
    const controller = new AbortController();
    const delay = window.setTimeout(() => {
      fetch(`/search?${new URLSearchParams({ q: value })}`, { signal: controller.signal }).then(async (response) => {
        if (!response.ok) throw new Error("Search failed");
        const hits: SearchHit[] = await response.json();
        if (!controller.signal.aborted) setResult({ status: "done", hits });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ status: "error", hits: [] });
      });
    }, 160);
    return () => { window.clearTimeout(delay); controller.abort(); };
  }, [open, query]);

  function changeOpen(value: boolean) {
    setOpen(value);
    if (!value) {
      setQuery("");
      setResult({ status: "idle", hits: [] });
    }
  }

  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger asChild><button className="button secondary search-button" type="button" aria-label="全局搜索" aria-keyshortcuts="Control+K Meta+K">
      <Search size={16} /><span>搜索</span><kbd className="mono">Ctrl K</kbd>
    </button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="drawer-overlay" />
      <Dialog.Content className="drawer">
        <div className="drawer-heading"><div><Dialog.Title>全局搜索</Dialog.Title>
          <Dialog.Description>查找订单、采购、往来单位、物料、流水或商业单据。</Dialog.Description></div>
          <Dialog.Close className="icon-button" aria-label="关闭"><X size={18} /></Dialog.Close>
        </div>
        <label>搜索关键词<input type="search" value={query} maxLength={120} onChange={(event) => {
          const text = event.currentTarget.value;
          setQuery(text);
          setResult({ status: text.trim() ? "loading" : "idle", hits: [] });
        }} /></label>
        {result.status === "loading" && <p className="subtle search-feedback" role="status">正在搜索…</p>}
        {result.status === "error" && <p className="feedback error search-feedback" role="alert">搜索失败，请重新输入关键词或登录后重试。</p>}
        {result.status === "done" && (result.hits.length ? <ul className="search-results" aria-label="搜索结果">
          {result.hits.map((hit) => <li key={`${hit.kind}:${hit.id}`}><Link href={hit.href} className="search-result" onClick={() => changeOpen(false)}>
            <span>{hit.label}<small>{hit.detail}</small></span><span className="badge">{hit.kind}</span>
          </Link></li>)}
        </ul> : <p className="subtle search-feedback" role="status">没有找到匹配的业务记录。</p>)}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
