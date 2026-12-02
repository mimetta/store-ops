import SettingsBody from "../SettingsBody"
import { createClient } from "@/lib/supabase/server"
import { readAll } from "@/lib/supabase/read-all"
import NotInAdapos, { type OrphanProduct } from "./NotInAdapos"
import StockList from "@/app/(app)/sales/import/StockList"
import { can } from "@/lib/permissions"
import { currentProfile } from "@/lib/records"

/**
 * One tab of the settings page, as its own route.
 *
 * The menu used to carry "Settings" inside "Setting", and what somebody
 * wanted was a tab invisible from the menu. This renders the same
 * component with the tab fixed and the tab bar hidden — the page is not
 * copied, because five copies of four fetch patterns is how two screens
 * drift apart.
 *
 * The `settings` check is HERE as well as inside the body. Not
 * belt-and-braces: check:nav reads each page directory for a can() call,
 * and a gate that lives only in an imported component is invisible to it.
 * The capability a route requires should be legible in the route.
 */
export default async function Page() {
  const profile = await currentProfile()
  if (!can(profile, "settings")) {
    return (
      <div className="empty">
        <p className="empty-title">Settings are for managers and admins only.</p>
      </div>
    )
  }
  // AdaPOS is the product master (107), so this page is where the
  // exceptions are reviewed: what we carry that AdaPOS does not.
  //
  // `products_not_in_adapos` is security_invoker, so this read is scoped by
  // the reader's own permissions rather than the view owner's.
  const supabase = createClient()
  // rows: paged — one row per product nothing has carried for 90 days.
  // With the product master heading past 1,000, so can this.
  const [data, { data: span }] = await Promise.all([
    readAll((from, to) => supabase
      .from("products_to_review")
      .select("id, sku, name, type, grouping, on_count_list, last_bill_date, last_stock_file_date, may_switch_off")
      .order("grouping")
      .order("name")
      .range(from, to)),
    supabase
      .from("bill_history_span")
      .select("days_spanned, ninety_days_in")
      .maybeSingle(),
  ])
  const history = span as { days_spanned: number; ninety_days_in: boolean } | null

  const rows: OrphanProduct[] = ((data ?? []) as {
    id: string; sku: string; name: string; type: string | null
    grouping: string; on_count_list: boolean
    last_bill_date: string | null; last_stock_file_date: string | null
    may_switch_off: boolean
  }[]).map((r) => ({
    id: r.id, sku: r.sku, name: r.name, type: r.type,
    grouping: r.grouping, onCountList: r.on_count_list,
    lastBillDate: r.last_bill_date, lastStockFileDate: r.last_stock_file_date,
    maySwitchOff: r.may_switch_off,
  }))

  return (
    <>
      <SettingsBody only="fg" />
      <div className="p-4 md:p-6 max-w-5xl mx-auto pt-0">
        {/* The stock-on-hand loader lives HERE, not on Import. A KA uploads
            the bill report and nothing else; this fills the product list in
            one go and nobody needs it day to day. */}
        <StockList n={1} mayLoad={can(profile, "settings")} optional />
        <NotInAdapos
          rows={rows}
          mayManage={can(profile, "settings")}
          billDays={Number(history?.days_spanned ?? 0)}
          ninetyDaysIn={!!history?.ninety_days_in}
        />
      </div>
    </>
  )
}
