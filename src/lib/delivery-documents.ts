"use client"

import { createClient } from "@/lib/supabase/client"

/**
 * A shipment's papers: the DOI or SO, the DO, the signed DO, a problem photo.
 *
 * ── WHY NOT delivery-photos ───────────────────────────────────────────────
 *
 * That bucket is images only at 5 MB, and it holds three rows of evidence
 * attached to deliveries already received — they stay where they are. A DOI
 * or SO is a DOCUMENT: usually a PDF, often several pages. 130 gave these
 * their own private bucket at 15 MB with `application/pdf` allowed.
 *
 * The rules are otherwise identical, deliberately: private, branch-first
 * path, read and write behind `can_access_branch` plus a capability, no
 * UPDATE policy anywhere, and the same `check:rls` storage assertions.
 */

export const BUCKET = "delivery-documents"

/** The five kinds, as 130's CHECK constraint spells them. */
export type DocKind = "doi" | "so" | "do" | "signed_do" | "problem_photo"

export const KIND_LABEL: Record<DocKind, string> = {
  doi: "DOI",
  so: "SO",
  do: "DO",
  signed_do: "Signed DO",
  problem_photo: "Photo of the problem",
}

/** 15 MB, matching the bucket. Checked here so the refusal is readable. */
const MAX_BYTES = 15 * 1024 * 1024

const ALLOWED = [
  "application/pdf",
  "image/jpeg", "image/png", "image/webp", "image/heic",
]

function extensionFor(file: File): string {
  const fromName = file.name.includes(".") ? file.name.split(".").pop() : null
  if (fromName && fromName.length <= 5) return fromName.toLowerCase()
  return file.type === "application/pdf" ? "pdf" : "jpg"
}

export async function uploadDocument(args: {
  file: File
  deliveryId: string
  branchId: string
  kind: DocKind
}): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const { file, deliveryId, branchId, kind } = args

  if (!ALLOWED.includes(file.type)) {
    return { ok: false, error: `${file.type || "That file"} is not a PDF or an image.` }
  }
  if (file.size > MAX_BYTES) {
    return {
      ok: false,
      error: `That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is 15 MB.`,
    }
  }

  const sb = createClient()

  // ── A FRESH PATH FOR EVERY ATTEMPT ──────────────────────────────────────
  //
  // Never a stable name. 082's lesson: a retry that depends on cleaning up
  // after the last one breaks for exactly the person retrying — the delete
  // needed a capability the uploader did not hold, so the orphan stayed and
  // the retry collided with it. Idempotency by fresh identity, not by tidying.
  //
  // Branch first, because the path IS the permission: one
  // can_access_branch(foldername(name)[1]) rather than a join on every read.
  const path = `${branchId}/${deliveryId}/${kind}-${crypto.randomUUID()}.${extensionFor(file)}`

  const { error: upErr } = await sb.storage.from(BUCKET).upload(path, file, {
    contentType: file.type,
    // No upsert: a document is evidence, and evidence that can be replaced
    // in place is evidence that can change under the person relying on it.
    upsert: false,
  })
  if (upErr) return { ok: false, error: upErr.message }

  // The row is what makes the file a document. A file with no row is an
  // orphan nothing reads; a row with no file is a broken link — so the row
  // is written second, and a failure here leaves only the harmless kind.
  const { error: rowErr } = await sb.from("delivery_documents").insert({
    delivery_id: deliveryId,
    branch_id: branchId,
    kind,
    storage_path: path,
    byte_size: file.size,
  })
  if (rowErr) return { ok: false, error: rowErr.message }

  return { ok: true, path }
}

/**
 * A URL that works for an hour.
 *
 * Minted per request and never stored. A stored signed URL silently stops
 * working, and a shipment's papers are looked at long after the shipment.
 */
export async function signedUrl(path: string, seconds = 3600) {
  const sb = createClient()
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, seconds)
  if (error) return null
  return data?.signedUrl ?? null
}
