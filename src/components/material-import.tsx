"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { importMaterials, previewMaterials } from "@/app/actions";
import { csvTextEncoding, materialCsvColumns, materialCsvFields, materialCsvMaxBytes, materialCsvMaxRows,
  readMaterialCsv, suggestMaterialCsvMapping, type MaterialCsvField, type MaterialCsvMapping } from "@/domain/material-csv";
import type { MaterialCsvPreview } from "@/modules/material-import";

const pageSize = 25;
const previewFields = ["sku", "name", "unit", "safety"] as const;
type ImportFile = { name: string; content: string; headers: string[]; count: number };
type Preview = { data: MaterialCsvPreview; requestKey: string };

export function MaterialImport() {
  const [file, setFile] = useState<ImportFile>();
  const [mapping, setMapping] = useState<MaterialCsvMapping>();
  const [preview, setPreview] = useState<Preview>();
  const [loading, setLoading] = useState(false);
  const [pending, transition] = useTransition();
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [page, setPage] = useState(0);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const fileVersion = useRef(0);
  const busy = loading || pending;

  function clearPreview() {
    setPreview(undefined);
    setPage(0);
    setErrorsOnly(false);
    setError("");
    setSuccess("");
  }

  async function selectFile(selected?: File) {
    const version = ++fileVersion.current;
    clearPreview();
    setFile(undefined);
    setMapping(undefined);
    if (!selected) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      if (selected.size > materialCsvMaxBytes) throw new Error("CSV 文件不能超过 1 MiB");
      const content = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
      const { headers, rows } = readMaterialCsv(content);
      if (fileVersion.current !== version) return;
      setMapping(suggestMaterialCsvMapping(headers));
      setFile({ name: selected.name, content, headers, count: rows.length });
    } catch (failure) {
      if (fileVersion.current === version) {
        setError(failure instanceof TypeError ? "文件编码不可读取，请另存为 UTF-8 CSV" :
          failure instanceof Error ? failure.message : "读取 CSV 失败");
      }
    } finally {
      if (fileVersion.current === version) setLoading(false);
    }
  }

  function inspect() {
    if (!file || !mapping || busy) return;
    clearPreview();
    transition(async () => {
      try {
        const result = await previewMaterials(file.content, mapping);
        if (result.preview) setPreview({ data: result.preview, requestKey: crypto.randomUUID() });
        else setError(result.error ?? "生成预览失败");
      } catch {
        setError("生成预览失败，请重试");
      }
    });
  }

  function commit() {
    if (!file || !mapping || !preview?.data.digest || busy || success) return;
    setError("");
    transition(async () => {
      try {
        const result = await importMaterials(file.content, mapping, preview.data.digest, preview.requestKey);
        if (result.success) setSuccess(result.success);
        else setError(result.error ?? "导入失败");
      } catch {
        setError("提交结果暂不可用，可以重试确认");
      }
    });
  }

  function mappingField(key: MaterialCsvField) {
    if (!file || !mapping) return null;
    const labelId = `csv-field-${key}`;
    return <label key={key}><span id={labelId}>{materialCsvFields[key].label}</span>
      <select aria-labelledby={labelId} value={mapping[key] ?? ""} disabled={busy} onChange={(event) => {
        clearPreview();
        setMapping({ ...mapping, [key]: event.target.value ? Number(event.target.value) : null });
      }}>
        <option value="">不使用</option>
        {file.headers.map((name, index) => name === csvTextEncoding ? null :
          <option key={index} value={index}>{name || "无表头"}（第 {index + 1} 列）</option>)}
      </select>
    </label>;
  }

  const rows = preview?.data.rows.filter((row) => !errorsOnly || row.errors.length) ?? [];
  const pages = Math.ceil(rows.length / pageSize);

  return <div className="stack">
    <section className="panel">
      <div className="section-heading"><h2>选择 CSV 文件</h2><Link className="text-link" href="/inventory/export?template=1" prefetch={false} download>下载 CSV 模板</Link></div>
      <div className="panel-body form-stack">
        <label>物料档案 CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void selectFile(event.target.files?.[0])} /></label>
        <p className="subtle">使用 UTF-8 CSV，首行为表头。每次最多 {materialCsvMaxRows} 条、1 MiB。</p>
        {loading && <p role="status">正在读取文件…</p>}
        {file && <p className="subtle">{file.name} · <span className="mono">{file.count}</span> 条</p>}
      </div>
    </section>
    {file && mapping && <section className="panel">
      <div className="section-heading"><h2>字段映射</h2></div>
      <div className="panel-body form-stack">
        <div className="form-pair">{mappingField("sku")}{mappingField("name")}</div>
        <details>
          <summary>其他物料字段</summary>
          <div className="form-pair">{materialCsvColumns.filter((key) => key !== "sku" && key !== "name").map(mappingField)}</div>
        </details>
        <p className="subtle">未指定计量单位、数量小数位和安全库存时，分别使用「件」、0 和 0。</p>
        <div><button type="button" className="button primary" onClick={inspect} disabled={busy}>校验并预览</button></div>
      </div>
    </section>}
    {error && <p className="feedback error" role="alert">{error}</p>}
    {pending && <p className="feedback" role="status">正在处理…</p>}
    {success && <p className="feedback success" role="status">{success} · <Link href="/inventory" className="text-link">查看物料</Link></p>}
    {preview && <section className="panel">
      <div className="section-heading">
        <div><h2>导入预览</h2><p>共 {preview.data.rows.length} 条，{preview.data.errorRows} 条需要修正</p></div>
        {preview.data.errorRows > 0 && <button type="button" className="button secondary" aria-pressed={errorsOnly} onClick={() => {
          setErrorsOnly(!errorsOnly);
          setPage(0);
        }}>{errorsOnly ? "显示全部" : "仅看错误"}</button>}
      </div>
      <div className="table-scroll"><table><thead><tr><th>CSV 行</th>
        {previewFields.map((key) => <th key={key} className={key === "safety" ? "numeric" : undefined}>{materialCsvFields[key].label}</th>)}
        <th>校验结果</th><th>其他字段</th>
      </tr></thead><tbody>
        {rows.slice(page * pageSize, (page + 1) * pageSize).map(({ line, values, errors }) => {
          const fields = materialCsvColumns.filter((key) => !previewFields.some((field) => field === key) && values[key]);
          return <tr key={line}><td className="mono">{line}</td>
            {previewFields.map((key) => <td key={key} className={key === "safety" ? "numeric" : undefined}>{values[key] || "—"}</td>)}
            <td>{errors.length ? <ul>{errors.map((issue) => <li key={issue}>{issue}</li>)}</ul> : "可导入"}</td>
            <td>{fields.length ? <details><summary>查看</summary><dl className="facts compact">{fields.map((key) =>
              <div key={key}><dt>{materialCsvFields[key].label}</dt><dd>{values[key]}</dd></div>)}</dl></details> : "—"}</td></tr>;
        })}
      </tbody></table></div>
      {pages > 1 && <div className="pagination">
        <button type="button" className="button secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
        <span className="mono">{page + 1} / {pages}</span>
        <button type="button" className="button secondary" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>下一页</button>
      </div>}
      {!success && <div className="panel-body order-widget">
        <button type="button" className="button primary" disabled={busy || !preview.data.digest} onClick={commit}>确认导入</button>
        {preview.data.errorRows > 0 && <p className="subtle">请修正所有错误后重新上传。这批物料尚未导入。</p>}
      </div>}
    </section>}
  </div>;
}
