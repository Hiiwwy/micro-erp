"use client";

import { ArrowDownUp, ChartNoAxesCombined, CircleGauge, ClipboardList, Database, FolderTree, Landmark, Coins, LogOut, Menu, Moon, PanelLeftClose, Sun, Monitor, Users, CalendarClock, ReceiptText, ShoppingCart, Truck, Boxes, HandCoins } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { signOut } from "@/app/actions";
import { GlobalSearch } from "./global-search";
import { CreateMenu, type CreateOption } from "./forms";

export const views = [
  { group: "工作台", pages: [{ key: "overview", label: "经营总览", Icon: CircleGauge }] },
  { group: "业务管理", pages: [{ key: "orders", label: "订单管理", Icon: ClipboardList }, { key: "purchases", label: "采购管理", Icon: ShoppingCart }, { key: "inventory", label: "库存管理", Icon: Boxes }, { key: "customers", label: "客户管理", Icon: Users }, { key: "suppliers", label: "供应商管理", Icon: Truck }] },
  { group: "财务管理", pages: [{ key: "accounts", label: "资金账户", Icon: Landmark }, { key: "flows", label: "资金流水", Icon: ArrowDownUp }, { key: "receivables", label: "待收款", Icon: CalendarClock }, { key: "payables", label: "待付款", Icon: HandCoins }, { key: "reports", label: "财务报表", Icon: ChartNoAxesCombined }] },
  { group: "商业单据", pages: [{ key: "receipts", label: "单据中心", Icon: ReceiptText }] },
  { group: "系统管理", pages: [{ key: "categories", label: "分类管理", Icon: FolderTree }, { key: "currencies", label: "币种与汇率", Icon: Coins }, { key: "data", label: "备份与恢复", Icon: Database }] },
];

export function Frame({ children, options }: { children: ReactNode; options: CreateOption[] }) {
  const pathname = usePathname();
  const current = views.flatMap((item) => item.pages).find(({ key }) =>
    pathname === `/${key}` || pathname.startsWith(`/${key}/`) || (key === "receipts" && pathname.startsWith("/commercial/")));
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setMobile(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function changeTheme(mode: "light" | "dark" | "system") {
    document.documentElement.dataset.theme = mode;
    window.localStorage.setItem("micro-erp-theme", mode);
  }

  return <div className={`app-shell ${collapsed ? "collapsed" : ""}`}>
    {mobile && <button className="nav-overlay" onClick={() => setMobile(false)} aria-label="关闭导航" />}
    <aside className={`sidebar ${mobile ? "mobile-open" : ""}`}>
      <Link href="/overview" className="brand" onClick={() => setMobile(false)}><span className="brand-mark">M</span><span className="nav-text">Micro ERP<small>个人工作室</small></span></Link>
      <nav aria-label="主导航">{views.map(({ group, pages }) => <div className="nav-group" key={group}>
        <div className="nav-label">{group}</div>
        {pages.map(({ key, label, Icon }) => <Link key={key} className="nav-link" title={label} href={`/${key}`} aria-current={current?.key === key ? "page" : undefined} onClick={() => setMobile(false)}>
          <Icon size={16} /><span className="nav-text">{label}</span>
        </Link>)}
      </div>)}</nav>
      <div className="sidebar-footer"><form action={signOut}><button className="nav-link" type="submit" title="退出登录"><LogOut size={16} /><span className="nav-text">退出登录</span></button></form></div>
    </aside>
    <div className="app-main">
      <header className="topbar">
        <div className="toolbar-left">
          <button className="icon-button desktop-control" type="button" aria-label={collapsed ? "展开侧栏" : "折叠侧栏"} onClick={() => setCollapsed(!collapsed)}><PanelLeftClose size={18} /></button>
          <button className="icon-button mobile-control" type="button" aria-label="打开导航" aria-expanded={mobile} onClick={() => setMobile(!mobile)}><Menu size={19} /></button>
          <div className="breadcrumb">工作室 <span aria-hidden>/</span> <strong>{current?.label || "新增业务"}</strong></div>
        </div>
        <div className="toolbar-right">
          <GlobalSearch />
          <details className="menu"><summary className="icon-button" aria-label="主题设置"><Sun size={17} /></summary><div className="menu-popover">
            <button onClick={() => changeTheme("light")}><Sun size={15} />浅色</button>
            <button onClick={() => changeTheme("dark")}><Moon size={15} />深色</button>
            <button onClick={() => changeTheme("system")}><Monitor size={15} />跟随系统</button>
          </div></details>
          <CreateMenu key={pathname} label="新增业务" options={options} alwaysMenu />
        </div>
      </header>
      <main id="main-content" className="content">{children}</main>
    </div>
  </div>;
}
