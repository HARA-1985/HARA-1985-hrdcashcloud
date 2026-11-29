"use client";
import type { Ctx } from "../ctx";
import PlPanel from "../PlPanel";

/** 予算のダッシュボード */
export default function Dashboard({ ctx }: { ctx: Ctx }) {
  return <PlPanel ctx={ctx} />;
}
