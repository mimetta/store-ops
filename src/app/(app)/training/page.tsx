"use client"

import { useEffect, useState, useCallback } from "react"
import { createClient } from "@/lib/supabase/client"
import { useProfile } from "@/lib/hooks"
import { can } from "@/lib/permissions"
import PageHeader from "@/components/retail/PageHeader"
import Drawer from "@/components/retail/Drawer"
import type { TrainingSession, TrainingProgress, TrainingStatus } from "@/types/retail"
import type { Profile } from "@/types/database"

const STATUS_STYLES: Record<TrainingStatus, { bg: string; text: string; label: string }> = {
  not_started: { bg: "bg-panel",       text: "text-muted",    label: "Not started" },
  in_progress: { bg: "bg-info-50",     text: "text-info-65",     label: "In progress" },
  completed:   { bg: "bg-sage/20",  text: "text-good-70",  label: "Completed" },
}

const STATUS_ORDER: TrainingStatus[] = ["not_started", "in_progress", "completed"]

export default function TrainingPage() {
  const { profile, loading: profileLoading } = useProfile()
  const [tab, setTab] = useState<"sessions" | "progress">("sessions")
  const [sessions, setSessions] = useState<TrainingSession[]>([])
  const [allProgress, setAllProgress] = useState<TrainingProgress[]>([])
  const [staff, setStaff] = useState<Profile[]>([])
  const [loading, setLoading] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [newTitle, setNewTitle] = useState("")
  const [newDesc, setNewDesc] = useState("")
  const [newRequired, setNewRequired] = useState("all")
  const [submitting, setSubmitting] = useState(false)
  const [assignDrawerOpen, setAssignDrawerOpen] = useState(false)
  const [assignSession, setAssignSession] = useState<TrainingSession | null>(null)
  const [assignStaffId, setAssignStaffId] = useState("")

  const supabase = createClient()
  // Two verbs: everyone sees their own training, a smaller set administers it.
  const canViewTraining   = can(profile, "training.view")
  const canManageTraining = can(profile, "training.manage")

  const loadData = useCallback(async () => {
    if (!profile) return
    setLoading(true)
    const [sessRes, staffRes] = await Promise.all([
      // rows: bounded — the training session list, tens of rows
      supabase.from("training_sessions").select("*").order("created_at", { ascending: false }),
      canManageTraining
        ? supabase.from("profiles").select("*").is("removed_at", null).order("full_name")
        : Promise.resolve({ data: [profile] }),
    ])
    const sessList = (sessRes.data ?? []) as TrainingSession[]
    setSessions(sessList)
    setStaff((staffRes.data ?? []) as Profile[])

    // Load progress
    // rows: bounded — one row per person per session
    let pq = supabase.from("training_progress").select("*, profiles(full_name,nickname), training_sessions(title)")
    if (!canManageTraining) pq = pq.eq("staff_id", profile.id)
    const { data: prog } = await pq
    setAllProgress((prog ?? []) as TrainingProgress[])
    setLoading(false)
  }, [profile, canManageTraining])

  useEffect(() => { loadData() }, [loadData])

  async function handleCreateSession(e: React.FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    const { error } = await supabase.from("training_sessions").insert({
      title: newTitle,
      description: newDesc || null,
      required_for: newRequired,
      created_by: profile?.id,
    })
    if (!error) {
      setNewTitle(""); setNewDesc(""); setNewRequired("all")
      setDrawerOpen(false)
      loadData()
    }
    setSubmitting(false)
  }

  async function handleAssign(e: React.FormEvent) {
    e.preventDefault()
    if (!assignSession || !assignStaffId) return
    await supabase.from("training_progress").upsert({
      session_id: assignSession.id,
      staff_id: assignStaffId,
      assigned_by: profile?.id,
      status: "not_started",
    }, { onConflict: "session_id,staff_id" })
    setAssignDrawerOpen(false)
    setAssignStaffId("")
    loadData()
  }

  async function cycleStatus(progressId: string, current: TrainingStatus) {
    if (!canManageTraining) return
    const next = STATUS_ORDER[(STATUS_ORDER.indexOf(current) + 1) % STATUS_ORDER.length]
    await supabase.from("training_progress").update({
      status: next,
      completed_at: next === "completed" ? new Date().toISOString() : null,
    }).eq("id", progressId)
    loadData()
  }

  // Compute completion % per session
  function completionPct(sessionId: string): number {
    const progs = allProgress.filter((p) => p.session_id === sessionId)
    if (!progs.length) return 0
    const done = progs.filter((p) => p.status === "completed").length
    return Math.round((done / progs.length) * 100)
  }

  // Sessions the current staff member is assigned to
  const myProgress = allProgress.filter((p) => p.staff_id === profile?.id)
  const displaySessions = canManageTraining ? sessions : sessions.filter((s) => myProgress.some((p) => p.session_id === s.id))

  // Until the profile arrives, `can()` answers false for everything — which
  // rendered a REFUSAL, not a blank. Every visitor was told they had no
  // access for as long as the fetch took, including the ones who do.
  // /settings had the right shape already; this is the rest of the class.
  if (profileLoading) return (
    <div className="flex items-center justify-center h-64 text-muted">Loading…</div>
  )

  if (!canViewTraining) return (
    <div className="flex items-center justify-center h-64 text-muted flex-col gap-2">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>
      <p className="text-sm">You do not have access to Training.</p>
    </div>
  )

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-4 md:p-6 max-w-6xl mx-auto space-y-4">
        <PageHeader
          title="Training"
          subtitle="Training sessions and staff progress"
          actions={
            canManageTraining && (
              <button onClick={() => setDrawerOpen(true)} className="btn-primary text-sm py-2 flex items-center gap-2">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                New Session
              </button>
            )
          }
        />

        {/* Tabs */}
        <div className="flex border-b border-sand gap-1">
          {(["sessions", "progress"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-4 py-2 text-sm font-medium capitalize transition-colors border-b-2 -mb-px ${
                tab === t ? "border-sand text-ink" : "border-transparent text-muted hover:text-ink"
              }`}
            >
              {t === "sessions" ? "Sessions" : "Staff Progress"}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="text-subtle text-sm py-12 text-center">Loading…</p>
        ) : tab === "sessions" ? (
          /* Sessions tab */
          <div className="space-y-3">
            {displaySessions.length === 0 && (
              <p className="text-subtle text-sm py-12 text-center">
                {canManageTraining ? "No sessions yet. Create one to get started." : "No training sessions assigned to you."}
              </p>
            )}
            {displaySessions.map((session) => {
              const pct = completionPct(session.id)
              const myProg = myProgress.find((p) => p.session_id === session.id)
              return (
                <div key={session.id} className="card p-4 flex items-start gap-4">
                  <div className="flex-1 min-w-0">
                    <p className="text-ink font-semibold">{session.title}</p>
                    {session.description && <p className="text-muted text-sm mt-0.5">{session.description}</p>}
                    <div className="flex items-center gap-3 mt-2">
                      <span className="badge bg-panel text-muted border border-sand text-[10px]">For: {session.required_for}</span>
                      {!canManageTraining && myProg && (
                        <span className={`badge ${STATUS_STYLES[myProg.status].bg} ${STATUS_STYLES[myProg.status].text} text-[10px]`}>
                          {STATUS_STYLES[myProg.status].label}
                        </span>
                      )}
                    </div>
                  </div>
                  {canManageTraining && (
                    <div className="flex items-center gap-4 shrink-0">
                      <div className="text-right">
                        <p className="text-xs text-muted mb-1">Completion</p>
                        <p className="text-lg font-bold text-ink">{pct}%</p>
                        <div className="w-16 h-1.5 bg-panel rounded-full overflow-hidden mt-1">
                          <div className="h-full bg-sage rounded-full transition-all" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                      <button
                        onClick={() => { setAssignSession(session); setAssignDrawerOpen(true) }}
                        className="btn-ghost border border-sand text-xs px-3 py-1.5"
                      >
                        Assign
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          /* Staff progress tab */
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-sand">
                    <th className="text-left px-4 py-3 text-muted font-medium">Staff</th>
                    {sessions.map((s) => (
                      <th key={s.id} className="text-center px-3 py-3 text-muted font-medium max-w-[100px]">
                        <span className="block truncate text-xs" title={s.title}>{s.title}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {staff.map((member) => (
                    <tr key={member.id} className="border-b border-sand hover:bg-panel transition-colors">
                      <td className="px-4 py-2.5">
                        <p className="text-ink font-medium">{member.nickname ?? member.full_name ?? member.email}</p>
                        {member.chapter && <p className="text-subtle text-xs">{member.chapter}</p>}
                      </td>
                      {sessions.map((session) => {
                        const prog = allProgress.find((p) => p.session_id === session.id && p.staff_id === member.id)
                        if (!prog) return (
                          <td key={session.id} className="px-3 py-2.5 text-center">
                            <span className="text-ink text-xs">—</span>
                          </td>
                        )
                        const style = STATUS_STYLES[prog.status]
                        return (
                          <td key={session.id} className="px-3 py-2.5 text-center">
                            <button
                              onClick={() => cycleStatus(prog.id, prog.status)}
                              className={`badge ${style.bg} ${style.text} text-[10px] ${canManageTraining ? "cursor-pointer hover:opacity-80" : "cursor-default"}`}
                              title={canManageTraining ? "Click to cycle status" : style.label}
                            >
                              {prog.status === "completed" ? "✓" : prog.status === "in_progress" ? "⋯" : "○"}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canManageTraining && (
              <div className="px-4 py-2 border-t border-sand text-xs text-subtle">
                Click a status cell to cycle: Not started → In progress → Completed
              </div>
            )}
          </div>
        )}
      </div>

      {/* New Session Drawer */}
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title="New Training Session">
        <form onSubmit={handleCreateSession} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Title *</label>
            <input required type="text" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="e.g. Product Knowledge Q3" className="input-field" />
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Description</label>
            <textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} rows={3} className="input-field resize-none" />
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Required for</label>
            <input type="text" value={newRequired} onChange={(e) => setNewRequired(e.target.value)} placeholder="all / managers / new-staff" className="input-field" />
          </div>
          <div className="flex gap-3 pt-2">
            <button type="submit" disabled={submitting} className="btn-primary flex-1 py-2.5">{submitting ? "Creating…" : "Create Session"}</button>
            <button type="button" onClick={() => setDrawerOpen(false)} className="btn-ghost flex-1 py-2.5 border border-sand">Cancel</button>
          </div>
        </form>
      </Drawer>

      {/* Assign Drawer */}
      <Drawer open={assignDrawerOpen} onClose={() => setAssignDrawerOpen(false)} title={`Assign: ${assignSession?.title ?? ""}`}>
        <form onSubmit={handleAssign} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Staff member *</label>
            <select required value={assignStaffId} onChange={(e) => setAssignStaffId(e.target.value)} className="input-field">
              <option value="">Select staff…</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>{s.nickname ?? s.full_name ?? s.email}</option>
              ))}
            </select>
          </div>
          <div className="flex gap-3 pt-2">
            <button type="submit" className="btn-primary flex-1 py-2.5">Assign</button>
            <button type="button" onClick={() => setAssignDrawerOpen(false)} className="btn-ghost flex-1 py-2.5 border border-sand">Cancel</button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
