import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/inter/wght.css";
import "@fontsource/noto-sans-sc/400.css";
import "@fontsource/noto-sans-sc/600.css";
import "./globals.css";

export const metadata: Metadata = { title: "Micro ERP · 个人工作室", description: "个人工作室资金与经营管理" };

const theme = "try{const t=localStorage.getItem('micro-erp-theme');if(['light','dark','system'].includes(t))document.documentElement.dataset.theme=t}catch{}";

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN" data-theme="system" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: theme }} /></head><body>{children}</body></html>;
}
