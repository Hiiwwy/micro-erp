import { redirect } from "next/navigation";
import { signIn } from "../actions";
import { sessionToken } from "../session";
import { ActionForm } from "@/components/forms";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ restored?: string }> }) {
  if (await sessionToken()) redirect("/overview");
  const { restored } = await searchParams;
  return <main className="login-page"><section className="login-card panel">
    <div className="brand"><span className="brand-mark">M</span><span>Micro ERP<small>个人工作室</small></span></div>
    <h1>登录工作室</h1>
    {restored === "1" && <p className="feedback success" role="status">数据已恢复，请重新登录。</p>}
    <ActionForm action={signIn} label="登录">
      <label>管理员密码<input type="password" name="password" required maxLength={256} autoComplete="current-password" /></label>
    </ActionForm>
    <p className="subtle">首次使用时，请在部署终端初始化管理员。</p>
  </section></main>;
}
