import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { migrate, withDatabase, type Sqlite } from "../src/db/database";
import { accountBalance, runCashCommand } from "../src/modules/funds";
import { averageCost, materialHistory, runInventoryCommand, stockPosition } from "../src/modules/inventory";
import { orderDetails, runOrderCommand } from "../src/modules/orders";
import { listPurchases, purchaseItems, runProcurementCommand } from "../src/modules/procurement";
import { purchaseDetails, runPurchaseLedger } from "../src/modules/purchase-ledger";
import { recognitionPeriod, runRecognitionCommand } from "../src/modules/recognition";

const firstDay = "2026-04-01";
const amount = (value: number) => BigInt(value) * 100n;
const units = (value: number) => BigInt(value) * 1_000_000n;
const group = { name: "供应商", person: "", phone: "", email: "", region: "", address: "", currency: "CNY", terms: "", note: "" };

function scenario(run: (sql: Sqlite) => void) {
  const root = mkdtempSync(join(tmpdir(),"micro-erp-inventory-"));
  try {
    migrate(root);
    withDatabase(run,root);
  } finally {
    rmSync(root,{ recursive: true, force: true });
  }
}

function base(sql: Sqlite) {
  const purchase = (raw: object, key = randomUUID()) => runPurchaseLedger(sql,key,raw);
  const inventory = (raw: object, key = randomUUID()) => runInventoryCommand(sql,key,raw);
  const supplierId = runProcurementCommand(sql,randomUUID(),{ type: "new_supplier", ...group }).id;
  const customerId = runOrderCommand(sql,randomUUID(),{ type: "new_customer", ...group, name: "客户" }).id;
  const createOrder = (name: string) => runOrderCommand(sql,randomUUID(),{ type: "create_order",customerId,name,date:firstDay,expected:"",note:"",confirm:true,
    items:[{description:name,quantity:"1",unit:"10000"}],plans:[] }).id;
  const accountId = runCashCommand(sql,randomUUID(),{ type:"create_account",name:"银行卡",amount:"20000",accountType:"bank",note:"",date:firstDay }).id;
  const materialId = inventory({ type:"save_material",id:"",sku:"SMD-1",name:"电阻",unit:"件",digits:"0",safety:"100",model:"",manufacturer:"",packaging:"",specs:"",
    category:"阻容",location:"A-01",supplierId,datasheet:"",note:"" }).id;
  const draft = (quantity: string, price: string, date = firstDay, freight = "0") => {
    const id = runProcurementCommand(sql,randomUUID(),{ type:"purchase_draft", id:"",supplierId,orderId:"",purpose:"stock",date,freight,extra:"0",note:"",
      items:[{description:"电阻",unitLabel:"件",quantity,price}] }).id;
    const itemId = purchaseItems(sql,id)[0].id;
    purchase({ type:"confirm_purchase",id,date,note:"",due:"",links:[{itemId,materialId,extra:""}] });
    const details = () => purchaseDetails(sql,listPurchases(sql).find((row) => row.id===id)!);
    return { id,itemId,details };
  };
  return { materialId,accountId,purchase,inventory,createOrder,draft };
}

it("matches S02–S05 through separate commitment, payment, receiving, stocking and historical issue snapshots", () => scenario((sql) => {
  const { materialId,accountId,purchase,inventory,createOrder,draft } = base(sql);
  const first = draft("1000","5");
  expect(first.details()).toMatchObject({ outstanding:amount(5000),payable:0n });
  purchase({ type:"purchase_pay",id:first.id,date:firstDay,accountId,amount:"5000",note:"备货预付" });
  expect(first.details()).toMatchObject({ advance:amount(5000),payable:0n });
  expect(stockPosition(sql,materialId).quantity).toBe(0n);
  purchase({ type:"purchase_receive",id:first.id,itemId:first.itemId,date:firstDay,quantity:"1000",stockNow:true,note:"全部验收" });
  expect(stockPosition(sql,materialId)).toMatchObject({ quantity:units(1000),value:amount(5000) });

  const a = createOrder("订单 A");
  const b = createOrder("订单 B");
  inventory({ type:"reserve_stock",id:materialId,orderId:a,date:firstDay,quantity:"200",release:false,note:"项目备料" });
  const issue = (orderId: string, quantity: string, key = randomUUID()) => inventory({ type:"issue_stock",id:materialId,orderId,date:firstDay,quantity,note:"生产领料" },key);
  expect(() => issue(b,"801")).toThrow(/可用库存不足/);
  const key = randomUUID();
  expect(issue(a,"200",key)).toEqual(issue(a,"200",key));
  issue(b,"300");
  expect(stockPosition(sql,materialId)).toMatchObject({ quantity:units(500),value:amount(2500),reserved:0n });
  expect(orderDetails(sql,a)).toMatchObject({ occurred:amount(1000),paid:0n,projectCash:0n });
  expect(orderDetails(sql,b)).toMatchObject({ occurred:amount(1500),paid:0n,projectCash:0n });
  expect(accountBalance(sql,accountId,firstDay)).toBe(amount(15000));

  const nextDay = "2026-04-02";
  const unpaid = draft("500","6",nextDay);
  purchase({ type:"purchase_receive",id:unpaid.id,itemId:unpaid.itemId,date:nextDay,quantity:"500",stockNow:false,note:"先验收" });
  expect(unpaid.details()).toMatchObject({ payable:amount(3000),appliedPayments:0n });
  expect(stockPosition(sql,materialId).quantity).toBe(units(500));
  const received = unpaid.details().items[0].details[0];
  for (const quantity of ["200","300"]) purchase({ type:"purchase_stock",id:unpaid.id,receiptId:received.id,date:nextDay,quantity,note:"分批入库" });
  expect(stockPosition(sql,materialId)).toMatchObject({ quantity:units(1000),value:amount(5500) });
  expect(averageCost(amount(5500),units(1000))).toBe("5.500000");
  expect(accountBalance(sql,accountId,nextDay)).toBe(amount(15000));
  purchase({ type:"purchase_pay",id:unpaid.id,date:nextDay,accountId,amount:"3000",note:"补付货款" });
  expect(unpaid.details().payable).toBe(0n);
  expect(accountBalance(sql,accountId,nextDay)).toBe(amount(12000));
  expect(stockPosition(sql,materialId).value).toBe(amount(5500));
  expect(orderDetails(sql,a).occurred).toBe(amount(1000));
  expect(orderDetails(sql,b).occurred).toBe(amount(1500));
  inventory({type:"stock_count",id:materialId,date:nextDay,kind:"count",quantity:"1000",amount:"",note:"实盘与账面一致"});
  expect(materialHistory(sql,materialId).counts[0]).toMatchObject({before_micro:units(1000),counted_micro:units(1000)});
  expect(stockPosition(sql,materialId).value).toBe(amount(5500));
  const subcent = draft("1000","0.0045","2026-04-03");
  purchase({type:"purchase_receive",id:subcent.id,itemId:subcent.itemId,date:"2026-04-03",quantity:"1000",stockNow:true,note:"小额物料到货"});
  expect(subcent.details()).toMatchObject({ commitment:450n, payable:450n });
  expect(stockPosition(sql,materialId).value).toBe(amount(5500)+450n);
}));

it("shortens accrued obligations by supplier credits and preserves pre-adjustment stock, costs and audit history", () => scenario((sql) => {
  const { materialId,accountId,purchase,inventory,createOrder,draft } = base(sql);
  const po = draft("10","5",firstDay,"1.01");
  purchase({ type:"purchase_receive",id:po.id,itemId:po.itemId,date:firstDay,quantity:"5",stockNow:false,note:"先验收" });
  const receiptId = po.details().items[0].details[0].id;
  purchase({ type:"purchase_stock",id:po.id,receiptId,date:firstDay,quantity:"3",note:"先导入三件" });
  const before = stockPosition(sql,materialId).value;
  purchase({ type:"purchase_price",id:po.id,itemId:po.itemId,date:firstDay,amount:"6",note:"供应商正式调价" });
  expect(stockPosition(sql,materialId).value).toBe(before);
  expect(po.details()).toMatchObject({ commitment:6101n,variance:300n });
  purchase({ type:"purchase_stock",id:po.id,receiptId,date:firstDay,quantity:"2",note:"后来入库" });
  purchase({ type:"purchase_receive",id:po.id,itemId:po.itemId,date:firstDay,quantity:"5",stockNow:true,note:"剩余到货" });
  expect(stockPosition(sql,materialId).value + po.details().variance).toBe(6101n);
  const paid = purchase({ type:"purchase_pay",id:po.id,date:firstDay,accountId,amount:"61.01",note:"全部付款" });
  purchase({ type:"purchase_return",id:po.id,receiptId,date:firstDay,quantity:"2",note:"发回两件" });
  expect(po.details().toRefund).toBe(0n);
  const returned = po.details().returns[0];
  purchase({ type:"purchase_credit",id:po.id,movementId:returned.id,date:firstDay,amount:"10",note:"供应商确认贷项" });
  expect(po.details()).toMatchObject({ toRefund:1000n,accrued:5101n,payable:0n });
  purchase({ type:"purchase_refund",id:po.id,date:firstDay,accountId,originalId:paid.id,amount:"10",note:"收到供应商退款" });
  expect(po.details()).toMatchObject({ toRefund:0n,appliedPayments:5101n,payable:0n });
  const order = createOrder("项目领退");
  const issue = inventory({ type:"issue_stock",id:materialId,orderId:order,date:firstDay,quantity:"2",note:"加工领料" });
  const orderBefore = orderDetails(sql,order);
  const original = orderBefore.costs[0];
  runOrderCommand(sql,randomUUID(),{ type:"deliver_order",id:order,date:firstDay,final:true,note:"全部交付" });
  const batch = orderDetails(sql,order).deliveries[0].id;
  runRecognitionCommand(sql,randomUUID(),{ type:"recognize_delivery",orderId:order,deliveryId:batch,date:"",amount:"10000",reduceRevenue:false,
    note:"项目履约结转",costs:[{id:original.id,amount:`${original.amount_minor/100n}.${String(original.amount_minor%100n).padStart(2,"0")}`,reduce:false}] });
  inventory({ type:"return_stock",id:materialId,original:issue.id,date:"2026-05-01",quantity:"1",note:"剩料退回库存" });
  const historical = materialHistory(sql,materialId).movements.find((row)=>row.id===issue.id)!;
  const correction = recognitionPeriod(sql,"2026-05-01","2026-05-31");
  expect(historical.value_minor).toBe(-original.amount_minor);
  expect(recognitionPeriod(sql,"2026-04-01","2026-04-30").cost).toBe(original.amount_minor);
  expect(correction.cost).toBeLessThan(0n);
  expect(orderDetails(sql,order).occurred).toBe(original.amount_minor+correction.cost);
  expect(accountBalance(sql,accountId,"2026-05-01")).toBe(amount(20000)-5101n);
}));

it("serializes competing project issues from two SQLite connections", async () => {
  const root = mkdtempSync(join(tmpdir(),"micro-erp-stock-race-"));
  try {
    migrate(root);
    const fixture = withDatabase((sql) => {
      const { materialId, inventory, createOrder } = base(sql);
      inventory({ type:"stock_count",id:materialId,date:firstDay,kind:"opening",quantity:"100",amount:"500",note:"库存并发验证" });
      return { materialId, orderIds: [createOrder("并发项目 A"), createOrder("并发项目 B")] };
    },root);
    const script = `const {randomUUID} = require('node:crypto');
      const {writeFileSync} = require('node:fs');
      const {join} = require('node:path');
      const {withDatabase} = require('./src/db/database.ts');
      const {runInventoryCommand} = require('./src/modules/inventory.ts');
      const input = JSON.parse(process.env.STUDIO_STOCK_TEST_INPUT);
      const marker = join(process.env.MICRO_ERP_DATA_DIR, input.orderId);
      try { withDatabase(sql => runInventoryCommand(sql,randomUUID(),input)); writeFileSync(marker, 'committed'); }
      catch (error) { if (!String(error).includes('可用库存不足')) throw error; writeFileSync(marker, 'blocked'); }`;
    const start = promisify(execFile);
    const results = await Promise.allSettled(fixture.orderIds.map((orderId) => start(process.execPath,["--import","tsx","-e",script],{
      env: { ...process.env, NODE_OPTIONS:"", MICRO_ERP_DATA_DIR:root, STUDIO_STOCK_TEST_INPUT:JSON.stringify({
        type:"issue_stock",id:fixture.materialId,orderId,date:firstDay,note:"并发领料",quantity:"80",
      }) }, timeout: 20_000,
    })));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    const outcomes = fixture.orderIds.map((orderId) => readFileSync(join(root,orderId),"utf8"));
    expect(outcomes.sort()).toEqual(["blocked","committed"]);
    expect(withDatabase((sql) => stockPosition(sql,fixture.materialId),root)).toMatchObject({ quantity:units(20),value:amount(100) });
  } finally {
    rmSync(root,{ recursive: true, force: true });
  }
},25_000);
