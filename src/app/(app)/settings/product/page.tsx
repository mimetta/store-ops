import SettingsBody from "../SettingsBody"
import { createClient } from "@/lib/supabase/server"
import NotInAdapos, { type OrphanProduct } from "./NotInAdapos"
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
  const { data } = await supabase
    .from("products_not_in_adapos")
    .select("id, sku, name, type, grouping, on_count_list")
    .order("grouping")
    .order("name")

  const rows: OrphanProduct[] = ((data ?? []) as {
    id: string; sku: string; name: string; type: string | null
    grouping: string; on_count_list: boolean
  }[]).map((r) => ({
    id: r.id, sku: r.sku, name: r.name, type: r.type,
    grouping: r.grouping, onCountList: r.on_count_list,
  }))

  return (
    <>
      <SettingsBody only="fg" />
      <div className="p-4 md:p-6 max-w-5xl mx-auto pt-0">
        <NotInAdapos rows={rows} mayManage={can(profile, "settings")} />
      </div>
    </>
  )
}
