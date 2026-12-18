/** PostgREST の返却上限を越えても取得する。呼び出し側で一意な順序を指定する。 */
export async function allRows<T>(read: (from: number, to: number) => PromiseLike<{
  data: T[] | null; error: { message: string } | null; count: number | null;
}>) {
  const rows: T[] = [];
  for (;;) {
    const { data, error, count } = await read(rows.length, rows.length + 499);
    if (error) return { data: null, error };
    if (!data?.length) return count != null && count > rows.length
      ? { data: null, error: { message: "読み込み中にデータが変わりました。更新してください" } }
      : { data: rows, error: null };
    rows.push(...data);
    if (count != null && rows.length >= count) return { data: rows, error: null };
  }
}
