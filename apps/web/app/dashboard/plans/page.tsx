"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { API_BASE } from "@/lib/api";
import { Lang, TranslationKey, useTranslations } from "@/lib/i18n";
import { useDashLang, useDashUser } from "../context";

// ─── Types (match GET /api/plans/:orgId) ──────────────────────────────────────

type DisplayStatus = "done" | "adapted" | "needs_support" | "due_this_week" | "on_track" | "upcoming";
type OwnerRole = "MANAGER" | "HR" | "SPONSOR" | "TEAM";
type UpdateType =
  | "DONE" | "NOT_YET" | "NEEDS_SUPPORT" | "ADAPTED"
  | "ACKNOWLEDGED" | "SUPPORT_OFFERED" | "REOPENED" | "COMMENT";

type Person = { id: string; firstName: string; lastName: string };
type Dept = { id: string; name: string; nameAr: string | null };
type WatchFor = { text: string; sourceKeys: string[] };

type StepUpdate = { id: string; type: UpdateType; note: string | null; userId: string; createdAt: string };

type Step = {
  id: string;
  order: number;
  evidenceLevel: string;
  workstreamEn: string | null; workstreamAr: string | null;
  whenEn: string; whenAr: string;
  titleEn: string; titleAr: string;
  bodyEn: string; bodyAr: string;
  whoEn: string; whoAr: string;
  outputEn: string; outputAr: string;
  evidenceNoteEn: string; evidenceNoteAr: string;
  ownerRole: OwnerRole;
  ownerUserId: string | null;
  owner: Person | null;
  dueOffsetDays: number;
  dueAt: string | null;
  state: string;
  completedAt: string | null;
  updatedAt: string;
  updates: StepUpdate[];
  displayStatus: DisplayStatus;
};

type Plan = {
  id: string;
  departmentId: string | null;
  partnerDepartmentId: string | null;
  templateKey: string;
  status: "DRAFT" | "ACTIVE" | "COMPLETED" | "ARCHIVED";
  titleEn: string; titleAr: string;
  introEn: string; introAr: string;
  doneWhenEn: string; doneWhenAr: string;
  watchForEn: WatchFor[]; watchForAr: WatchFor[];
  approvedAt: string | null;
  updatedAt: string;
  department: Dept | null;
  partnerDepartment: Dept | null;
  sponsor: Person | null;
  steps: Step[];
};

type Cycle = { id: string; status: string; startsAt: string };
type Directory = {
  users: (Person & { role: string; departmentId: string | null })[];
  departments: Dept[];
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

function fmtDate(iso: string | null | undefined, lang: Lang): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString(lang === "ar" ? "ar-SA-u-ca-gregory-nu-latn" : "en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Riyadh",
  });
}

function pick<T extends Record<string, unknown>>(obj: T, base: string, lang: Lang): string {
  return (obj[`${base}${lang === "ar" ? "Ar" : "En"}`] as string | null) ?? "";
}

function deptName(d: Dept | null, lang: Lang): string | null {
  if (!d) return null;
  return lang === "ar" ? d.nameAr ?? d.name : d.name;
}

function personName(p: Person | null | undefined): string | null {
  return p ? `${p.firstName} ${p.lastName}`.trim() : null;
}

const MANAGER_NOTE_TYPES: UpdateType[] = ["NEEDS_SUPPORT", "ADAPTED", "COMMENT", "NOT_YET", "DONE", "REOPENED"];

function latestManagerNote(step: Step): string | null {
  for (let i = step.updates.length - 1; i >= 0; i--) {
    const u = step.updates[i];
    if (u.note && MANAGER_NOTE_TYPES.includes(u.type)) return u.note;
  }
  return null;
}

function lastOf(step: Step, type: UpdateType): StepUpdate | null {
  for (let i = step.updates.length - 1; i >= 0; i--) if (step.updates[i].type === type) return step.updates[i];
  return null;
}

/** A leadership response of `type` given after the manager's latest `after` update. */
function respondedSince(step: Step, type: UpdateType, after: UpdateType): StepUpdate | null {
  const response = lastOf(step, type);
  const trigger = lastOf(step, after);
  if (!response) return null;
  if (trigger && new Date(response.createdAt) < new Date(trigger.createdAt)) return null;
  return response;
}

// Colour is used only for status. Done, Upcoming and Adapted are neutral.
const CHIP: Record<DisplayStatus, { cls: string; dot?: string; check?: boolean }> = {
  on_track:      { cls: "bg-green-50 text-green-800 border-green-200", dot: "bg-green-500" },
  due_this_week: { cls: "bg-yellow-50 text-yellow-800 border-yellow-200", dot: "bg-yellow-500" },
  needs_support: { cls: "bg-orange-50 text-orange-800 border-orange-200", dot: "bg-orange-500" },
  done:          { cls: "bg-gray-100 text-gray-600 border-gray-200", check: true },
  adapted:       { cls: "bg-gray-100 text-gray-600 border-gray-200" },
  upcoming:      { cls: "bg-gray-100 text-gray-600 border-gray-200" },
};

// Arabic counts need four forms: 1, 2, 3–10, and 11+.
function createdKey(n: number): TranslationKey {
  if (n === 1) return "plans_created_1";
  if (n === 2) return "plans_created_2";
  if (n <= 10) return "plans_created_few";
  return "plans_created_many";
}

function planStatus(plan: Plan): DisplayStatus {
  const s = plan.steps.map((x) => x.displayStatus);
  if (s.length === 0) return "upcoming";
  if (s.includes("needs_support")) return "needs_support";
  if (s.includes("due_this_week")) return "due_this_week";
  if (s.every((x) => x === "done")) return "done";
  if (s.includes("on_track") || s.includes("done") || s.includes("adapted")) return "on_track";
  return "upcoming";
}

// ─── Small components ─────────────────────────────────────────────────────────

function StatusChip({ status, t }: { status: DisplayStatus; t: (k: TranslationKey) => string }) {
  const c = CHIP[status];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium ${c.cls}`}>
      {c.dot && <span className={`h-1.5 w-1.5 rounded-full ${c.dot}`} />}
      {c.check && (
        <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      )}
      {t(`plans_status_${status}` as TranslationKey)}
    </span>
  );
}

function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="mt-2 h-1.5 w-full max-w-[9rem] rounded-full bg-gray-100">
      <div className="h-full rounded-full bg-forest" style={{ width: `${pct}%` }} />
    </div>
  );
}

function Modal({ children, onClose, wide }: { children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/30 p-4 sm:p-8" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className={`w-full ${wide ? "max-w-3xl" : "max-w-xl"} rounded-2xl bg-white shadow-xl`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ActionPlansPage() {
  const lang = useDashLang();
  const user = useDashUser();
  const t = useTranslations(lang);

  const [orgId, setOrgId] = useState<string | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [nextRound, setNextRound] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [forbidden, setForbidden] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState<{ key: TranslationKey; n?: number } | null>(null);

  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [openStep, setOpenStep] = useState<{ step: Step; plan: Plan } | null>(null);
  const [approvePlan, setApprovePlan] = useState<Plan | null>(null);

  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const allowed = user?.role === "ADMIN" || user?.role === "EXECUTIVE";

  useEffect(() => {
    if (!user) return;
    const fromQuery = new URLSearchParams(window.location.search).get("org");
    setOrgId(user.organisationId || fromQuery || null);
  }, [user]);

  const authHeaders = useCallback((): Record<string, string> => {
    const token = localStorage.getItem("mindlign_token");
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  }, []);

  const load = useCallback(async () => {
    if (!orgId) return;
    setLoadFailed(false);
    try {
      const [plansRes, cyclesRes] = await Promise.all([
        fetch(`${API_BASE}/plans/${orgId}`, { headers: authHeaders() }),
        fetch(`${API_BASE}/assessments/cycles?organisationId=${orgId}`, { headers: authHeaders() }),
      ]);
      if (plansRes.status === 403) { setForbidden(true); return; }
      if (!plansRes.ok) throw new Error(String(plansRes.status));
      setPlans(await plansRes.json());

      const cycles: Cycle[] = cyclesRes.ok ? await cyclesRes.json() : [];
      const now = Date.now();
      const upcoming = cycles
        .filter((c) => (c.status === "DRAFT" || c.status === "ACTIVE") && new Date(c.startsAt).getTime() > now)
        .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
      setNextRound(upcoming[0]?.startsAt ?? null);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [orgId, authHeaders]);

  useEffect(() => {
    if (!user) return;
    if (!allowed) { setLoading(false); return; }
    if (!orgId) { setLoading(false); return; }
    setLoading(true);
    load();
  }, [user, allowed, orgId, load]);

  // ── Derived data ────────────────────────────────────────────────────────────

  const drafts = useMemo(() => plans.filter((p) => p.status === "DRAFT"), [plans]);
  const tracked = useMemo(
    () =>
      plans
        .filter((p) => p.status === "ACTIVE" || p.status === "COMPLETED")
        // Alphabetical by department, organisation-wide last. Never ordered by progress.
        .sort((a, b) => {
          if (!a.department) return 1;
          if (!b.department) return -1;
          return (deptName(a.department, lang) ?? "").localeCompare(deptName(b.department, lang) ?? "", lang);
        }),
    [plans, lang]
  );
  const activePlans = tracked.filter((p) => p.status === "ACTIVE");
  const trackedSteps = tracked.flatMap((p) => p.steps);
  const doneCount = trackedSteps.filter((s) => s.displayStatus === "done").length;
  const supportCount = trackedSteps.filter((s) => s.displayStatus === "needs_support").length;

  const approvedAt = tracked
    .map((p) => p.approvedAt)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1);
  const updatedAt = tracked
    .flatMap((p) => [p.updatedAt, ...p.steps.map((s) => s.updatedAt), ...p.steps.flatMap((s) => s.updates.map((u) => u.createdAt))])
    .sort()
    .at(-1);

  const attention = useMemo(() => {
    const items: { plan: Plan; step: Step }[] = [];
    for (const plan of tracked) {
      if (plan.status !== "ACTIVE") continue;
      for (const step of plan.steps) {
        const ds = step.displayStatus;
        if (ds === "needs_support" || ds === "adapted") items.push({ plan, step });
        else if (ds === "due_this_week" && (step.ownerRole === "HR" || step.ownerRole === "SPONSOR")) items.push({ plan, step });
      }
    }
    const rank: Partial<Record<DisplayStatus, number>> = { needs_support: 0, adapted: 1, due_this_week: 2 };
    return items.sort((a, b) => (rank[a.step.displayStatus] ?? 9) - (rank[b.step.displayStatus] ?? 9));
  }, [tracked]);

  const selectedPlan =
    tracked.find((p) => p.id === selectedPlanId) ??
    tracked.find((p) => planStatus(p) === "needs_support") ??
    tracked[0] ??
    null;

  // ── Actions ─────────────────────────────────────────────────────────────────

  async function generate() {
    if (!orgId) return;
    setGenerating(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/plans/${orgId}/generate`, { method: "POST", headers: authHeaders() });
      if (!res.ok) throw new Error();
      const { created } = (await res.json()) as { created: number; skipped: number };
      setNotice(created === 0 ? { key: "plans_none_needed" } : { key: createdKey(created), n: created });
      await load();
    } catch {
      setNotice({ key: "plans_action_error" });
    } finally {
      setGenerating(false);
    }
  }

  async function sendUpdate(stepId: string, type: UpdateType) {
    setBusyStep(stepId);
    setActionError(null);
    try {
      const res = await fetch(`${API_BASE}/plans/steps/${stepId}/updates`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ type }),
      });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setActionError(stepId);
    } finally {
      setBusyStep(null);
    }
  }

  // ── Render guards ───────────────────────────────────────────────────────────

  if (!user) return null;
  if (!allowed || forbidden) return <Centered>{t("plans_no_access")}</Centered>;
  if (!orgId) return <Centered>{t("plans_no_org")}</Centered>;
  if (loading) {
    return (
      <div className="flex items-center justify-center gap-3 py-24 text-sm text-gray-500">
        <div className="h-5 w-5 animate-spin rounded-full border-b-2 border-brand-500" />
        {t("plans_loading")}
      </div>
    );
  }

  const headerBits = [
    approvedAt && fill(t("plans_approved"), { date: fmtDate(approvedAt, lang) }),
    updatedAt && tracked.length > 0 && fill(t("plans_updated"), { date: fmtDate(updatedAt, lang) }),
    nextRound && fill(t("plans_next_round"), { date: fmtDate(nextRound, lang) }),
  ].filter(Boolean);

  return (
    <div className="mx-auto max-w-6xl space-y-10 pb-10">
      {/* ── Header ── */}
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-gray-200 pb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{t("plans_title")}</h1>
          {headerBits.length > 0 && <p className="mt-1 text-sm text-gray-500">{headerBits.join(" · ")}</p>}
        </div>
        <button
          onClick={generate}
          disabled={generating}
          className="rounded-lg bg-forest px-4 py-2 text-sm font-semibold text-white hover:bg-forest-hover disabled:opacity-60"
        >
          {generating ? t("plans_generating") : t("plans_generate")}
        </button>
      </header>

      {loadFailed && <p className="rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-700">{t("plans_error")}</p>}
      {notice && (
        <p role="status" className="rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          {fill(t(notice.key), { n: notice.n ?? "" })}
        </p>
      )}

      {/* ── Drafts ── */}
      {drafts.length > 0 && (
        <section>
          <h2 className="text-lg font-bold text-gray-900">{t("plans_drafts_title")}</h2>
          <p className="mt-1 text-sm text-gray-500">{t("plans_drafts_sub")}</p>
          <ul className="mt-4 divide-y divide-gray-100 rounded-2xl border border-gray-200 bg-white">
            {drafts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-4 p-5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="rounded-md border border-gray-200 bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
                      {t("plans_draft_chip")}
                    </span>
                    <span className="text-xs text-gray-500">
                      {deptName(p.department, lang) ?? t("plans_all_departments")}
                    </span>
                  </div>
                  <p className="mt-1 font-semibold text-gray-900">{pick(p, "title", lang)}</p>
                </div>
                <button
                  onClick={() => setApprovePlan(p)}
                  className="rounded-lg bg-forest px-4 py-2 text-sm font-semibold text-white hover:bg-forest-hover"
                >
                  {t("plans_review_approve")}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {tracked.length === 0 && drafts.length === 0 && !notice && (
        <p className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">
          {t("plans_empty")}
        </p>
      )}

      {tracked.length > 0 && (
        <>
          {/* ── Progress summary ── */}
          <section>
            <h2 className="text-lg font-bold text-gray-900">{t("plans_summary_title")}</h2>
            <div className="mt-4 overflow-hidden rounded-2xl border border-gray-200 bg-white">
              <p className="p-6 text-lg font-semibold leading-relaxed text-gray-900">
                {doneCount > 0
                  ? fill(t("plans_summary_sentence"), { done: doneCount, total: trackedSteps.length })
                  : fill(t("plans_summary_none_done"), { total: trackedSteps.length })}
                {supportCount > 0 && (
                  <>
                    {" "}
                    {supportCount === 1 ? t("plans_summary_support_1") : fill(t("plans_summary_support_n"), { n: supportCount })}
                  </>
                )}
              </p>
              <div className="grid grid-cols-1 divide-y divide-gray-100 border-t border-gray-100 sm:grid-cols-3 sm:divide-x sm:divide-y-0 rtl:sm:divide-x-reverse">
                <Stat label={t("plans_stat_active")} value={activePlans.length} />
                <Stat label={t("plans_stat_done")} value={doneCount} of={trackedSteps.length} ofLabel={t("plans_of")} />
                <Stat label={t("plans_stat_support")} value={supportCount} />
              </div>
            </div>
          </section>

          {/* ── Needs your attention ── */}
          <section>
            <h2 className="text-lg font-bold text-gray-900">{t("plans_attention_title")}</h2>
            <p className="mt-1 text-sm text-gray-500">{t("plans_attention_sub")}</p>
            <div className="mt-4 divide-y divide-gray-100 rounded-2xl border border-gray-200 bg-white">
              {attention.length === 0 && <p className="p-5 text-sm text-gray-500">{t("plans_attention_empty")}</p>}
              {attention.map(({ plan, step }) => (
                <AttentionRow
                  key={step.id}
                  plan={plan}
                  step={step}
                  lang={lang}
                  t={t}
                  busy={busyStep === step.id}
                  failed={actionError === step.id}
                  onSend={(type) => sendUpdate(step.id, type)}
                  onOpen={() => setOpenStep({ step, plan })}
                />
              ))}
            </div>
          </section>

          {/* ── Plans by department ── */}
          <section>
            <h2 className="text-lg font-bold text-gray-900">{t("plans_by_dept_title")}</h2>
            <p className="mt-1 text-sm text-gray-500">{t("plans_by_dept_sub")}</p>
            <div className="mt-4 overflow-x-auto rounded-2xl border border-gray-200 bg-white">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500">
                    <th className="px-5 py-3 text-start font-medium">{t("plans_col_department")}</th>
                    <th className="px-5 py-3 text-start font-medium">{t("plans_col_plan")}</th>
                    <th className="px-5 py-3 text-start font-medium">{t("plans_col_progress")}</th>
                    <th className="px-5 py-3 text-start font-medium">{t("plans_col_status")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {tracked.map((p) => {
                    const done = p.steps.filter((s) => s.displayStatus === "done").length;
                    const st = planStatus(p);
                    const support = p.steps.filter((s) => s.displayStatus === "needs_support").length;
                    const nextDue = p.steps
                      .filter((s) => s.displayStatus !== "done" && s.dueAt)
                      .map((s) => s.dueAt!)
                      .sort()[0];
                    const managerOwner = personName(p.steps.find((s) => s.ownerRole === "MANAGER" && s.owner)?.owner);
                    const ownerLine = [
                      managerOwner ?? (p.steps.some((s) => s.ownerRole === "MANAGER") ? t("plans_owner_MANAGER") : t("plans_owner_HR")),
                      p.sponsor && fill(t("plans_sponsor"), { name: personName(p.sponsor)! }),
                    ].filter(Boolean).join(" · ");
                    return (
                      <tr
                        key={p.id}
                        className={`cursor-pointer align-top hover:bg-gray-50 ${selectedPlan?.id === p.id ? "bg-gray-50" : ""}`}
                        onClick={() => setSelectedPlanId(p.id)}
                      >
                        <td className="px-5 py-4 font-semibold text-gray-900">
                          {deptName(p.department, lang) ?? t("plans_all_departments")}
                        </td>
                        <td className="px-5 py-4">
                          <p className="font-semibold text-gray-900">{pick(p, "title", lang)}</p>
                          <p className="mt-1 text-xs text-gray-500">{ownerLine}</p>
                        </td>
                        <td className="px-5 py-4 text-gray-700">
                          {fill(t("plans_steps_done"), { done, total: p.steps.length })}
                          <ProgressBar done={done} total={p.steps.length} />
                        </td>
                        <td className="px-5 py-4">
                          <StatusChip status={st} t={t} />
                          <p className="mt-1 text-xs text-gray-500">
                            {support > 0
                              ? support === 1 ? t("plans_sub_support_1") : fill(t("plans_sub_support_n"), { n: support })
                              : nextDue
                                ? fill(t("plans_sub_next_due"), { date: fmtDate(nextDue, lang) })
                                : done === p.steps.length ? t("plans_sub_all_done") : null}
                          </p>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* ── Steps for the selected plan ── */}
          {selectedPlan && (
            <section>
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-gray-900">
                    {fill(t("plans_steps_title"), {
                      plan: deptName(selectedPlan.department, lang) ?? t("plans_all_departments"),
                    })}
                  </h2>
                  <p className="mt-1 text-sm text-gray-500">{t("plans_steps_sub")}</p>
                </div>
                <label className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm">
                  <span className="text-gray-500">{t("plans_select_plan")}</span>
                  <select
                    value={selectedPlan.id}
                    onChange={(e) => setSelectedPlanId(e.target.value)}
                    className="bg-transparent font-semibold text-gray-900 focus:outline-none"
                  >
                    {tracked.map((p) => (
                      <option key={p.id} value={p.id}>
                        {deptName(p.department, lang) ?? t("plans_all_departments")}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="mt-4 overflow-x-auto rounded-2xl border border-gray-200 bg-white">
                <table className="w-full min-w-[44rem] text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500">
                      <th className="w-10 px-5 py-3" />
                      <th className="px-3 py-3 text-start font-medium">{t("plans_col_step")}</th>
                      <th className="px-3 py-3 text-start font-medium">{t("plans_col_owner")}</th>
                      <th className="px-3 py-3 text-start font-medium">{t("plans_col_due")}</th>
                      <th className="px-3 py-3 text-start font-medium">{t("plans_col_status")}</th>
                      <th className="px-5 py-3 text-start font-medium">{t("plans_col_evidence")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {selectedPlan.steps.map((s) => (
                      <tr
                        key={s.id}
                        tabIndex={0}
                        className="cursor-pointer align-top hover:bg-gray-50 focus:bg-gray-50 focus:outline-none"
                        onClick={() => setOpenStep({ step: s, plan: selectedPlan })}
                        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setOpenStep({ step: s, plan: selectedPlan })}
                      >
                        <td className="px-5 py-4 text-gray-400">{s.order}</td>
                        <td className="px-3 py-4 font-semibold text-gray-900">{pick(s, "title", lang)}</td>
                        <td className="px-3 py-4 text-gray-600">{personName(s.owner) ?? t(`plans_owner_${s.ownerRole}` as TranslationKey)}</td>
                        <td className="whitespace-nowrap px-3 py-4 text-gray-700">
                          {s.displayStatus === "done" && s.completedAt
                            ? fill(t("plans_done_on"), { date: fmtDate(s.completedAt, lang) })
                            : fill(t("plans_due"), { date: fmtDate(s.dueAt, lang) })}
                        </td>
                        <td className="px-3 py-4"><StatusChip status={s.displayStatus} t={t} /></td>
                        <td className="px-5 py-4 text-gray-600">{evidenceLabel(s.evidenceLevel, t)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {/* ── Footer ── */}
      <footer className="flex flex-col justify-between gap-2 border-t border-gray-200 pt-5 text-xs text-gray-500 sm:flex-row">
        <p>{t("plans_footer_by_plan")}</p>
        <p>{t("plans_footer_support")}</p>
      </footer>

      {openStep && <StepDetail {...openStep} lang={lang} t={t} onClose={() => setOpenStep(null)} />}
      {approvePlan && orgId && (
        <ApproveDialog
          plan={approvePlan}
          orgId={orgId}
          lang={lang}
          t={t}
          headers={authHeaders}
          onClose={() => setApprovePlan(null)}
          onApproved={async () => {
            setApprovePlan(null);
            setNotice(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

// ─── Pieces ───────────────────────────────────────────────────────────────────

function Centered({ children }: { children: React.ReactNode }) {
  return <p className="mx-auto max-w-xl py-24 text-center text-sm text-gray-600">{children}</p>;
}

function Stat({ label, value, of, ofLabel }: { label: string; value: number; of?: number; ofLabel?: string }) {
  return (
    <div className="px-6 py-4">
      <p className="text-sm text-gray-500">{label}</p>
      <p className="mt-1 text-2xl font-bold text-gray-900">
        {value}
        {of !== undefined && (
          <span className="ms-2 font-mono text-sm font-semibold text-gray-500">
            {ofLabel} {of}
          </span>
        )}
      </p>
    </div>
  );
}

function evidenceLabel(level: string, t: (k: TranslationKey) => string): string {
  const key = `plans_evidence_${level}` as TranslationKey;
  const label = t(key);
  return label === key ? level : label;
}

function AttentionRow({
  plan, step, lang, t, busy, failed, onSend, onOpen,
}: {
  plan: Plan;
  step: Step;
  lang: Lang;
  t: (k: TranslationKey) => string;
  busy: boolean;
  failed: boolean;
  onSend: (type: UpdateType) => void;
  onOpen: () => void;
}) {
  const ds = step.displayStatus;
  const dept = deptName(plan.department, lang) ?? t("plans_all_departments");
  const owner = personName(step.owner) ?? t(`plans_owner_${step.ownerRole}` as TranslationKey);
  const note = latestManagerNote(step);

  const adaptedAt = lastOf(step, "ADAPTED")?.createdAt;
  const meta = [
    dept,
    ds === "adapted" && adaptedAt
      ? fill(t("plans_changed"), { date: fmtDate(adaptedAt, lang) })
      : fill(t("plans_due"), { date: fmtDate(step.dueAt, lang) }),
    owner,
  ].join(" · ");

  const offered =
    ds === "needs_support"
      ? respondedSince(step, "SUPPORT_OFFERED", "NEEDS_SUPPORT")
      : ds === "adapted" ? respondedSince(step, "SUPPORT_OFFERED", "ADAPTED") : null;
  const acknowledged = ds === "adapted" ? respondedSince(step, "ACKNOWLEDGED", "ADAPTED") : null;

  const btnPrimary = "rounded-lg bg-forest px-3.5 py-2 text-sm font-semibold text-white hover:bg-forest-hover disabled:opacity-60";
  const btnSecondary = "rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60";

  return (
    <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-start">
      <div className="w-36 shrink-0"><StatusChip status={ds} t={t} /></div>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-gray-500">{meta}</p>
        <button onClick={onOpen} className="mt-0.5 text-start font-semibold text-gray-900 hover:underline">
          {pick(step, "title", lang)}
        </button>
        {ds === "due_this_week" ? (
          <p className="mt-1 text-sm text-gray-700">
            <span className="font-semibold">{t("plans_expected_output")}</span> {pick(step, "output", lang)}
          </p>
        ) : (
          note && (
            <p className="mt-1 text-sm text-gray-700">
              <span className="font-semibold">{ds === "adapted" ? t("plans_manager_reason") : t("plans_manager_note")}</span> {note}
            </p>
          )
        )}
        {(offered || acknowledged) && (
          <p className="mt-2 text-xs text-gray-500">
            {[
              acknowledged && fill(t("plans_acknowledged_on"), { date: fmtDate(acknowledged.createdAt, lang) }),
              offered && fill(t("plans_support_offered"), { date: fmtDate(offered.createdAt, lang) }),
            ].filter(Boolean).join(" · ")}
          </p>
        )}
        {failed && <p className="mt-2 text-xs text-gray-700">{t("plans_action_error")}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {ds === "needs_support" && !offered && (
          <button disabled={busy} onClick={() => onSend("SUPPORT_OFFERED")} className={btnPrimary}>
            {busy ? t("plans_sending") : t("plans_arrange_conv")}
          </button>
        )}
        {ds === "adapted" && !acknowledged && (
          <button disabled={busy} onClick={() => onSend("ACKNOWLEDGED")} className={btnPrimary}>
            {busy ? t("plans_sending") : t("plans_acknowledge")}
          </button>
        )}
        {ds === "adapted" && !offered && (
          <button disabled={busy} onClick={() => onSend("SUPPORT_OFFERED")} className={btnSecondary}>
            {t("plans_discuss")}
          </button>
        )}
      </div>
    </div>
  );
}

function StepDetail({
  step, plan, lang, t, onClose,
}: {
  step: Step;
  plan: Plan;
  lang: Lang;
  t: (k: TranslationKey) => string;
  onClose: () => void;
}) {
  const workstream = pick(step, "workstream", lang);
  const rows: [TranslationKey, string][] = [
    ["plans_detail_when", pick(step, "when", lang)],
    ["plans_detail_who", pick(step, "who", lang)],
    ["plans_detail_what", pick(step, "body", lang)],
    ["plans_detail_output", pick(step, "output", lang)],
    ["plans_detail_evidence", [evidenceLabel(step.evidenceLevel, t), pick(step, "evidenceNote", lang)].filter(Boolean).join(" — ")],
  ];
  return (
    <Modal onClose={onClose}>
      <div className="border-b border-gray-100 p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs text-gray-500">
              {[deptName(plan.department, lang) ?? t("plans_all_departments"), workstream].filter(Boolean).join(" · ")}
            </p>
            <h3 className="mt-1 text-lg font-bold text-gray-900">
              {step.order}. {pick(step, "title", lang)}
            </h3>
          </div>
          <StatusChip status={step.displayStatus} t={t} />
        </div>
      </div>
      <dl className="space-y-4 p-6 text-sm">
        {rows.map(([k, v]) => v && (
          <div key={k}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t(k)}</dt>
            <dd className="mt-1 leading-relaxed text-gray-800">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex justify-end border-t border-gray-100 p-4">
        <button onClick={onClose} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50">
          {t("close")}
        </button>
      </div>
    </Modal>
  );
}

function ApproveDialog({
  plan, orgId, lang, t, headers, onClose, onApproved,
}: {
  plan: Plan;
  orgId: string;
  lang: Lang;
  t: (k: TranslationKey) => string;
  headers: () => Record<string, string>;
  onClose: () => void;
  onApproved: () => void;
}) {
  const [dir, setDir] = useState<Directory | null>(null);
  const [sponsorId, setSponsorId] = useState("");
  const [partnerId, setPartnerId] = useState(plan.partnerDepartmentId ?? "");
  const [managerId, setManagerId] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dirFailed, setDirFailed] = useState(false);

  const hasManagerSteps = plan.steps.some((s) => s.ownerRole === "MANAGER");

  useEffect(() => {
    fetch(`${API_BASE}/plans/${orgId}/directory`, { headers: headers() })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setDir)
      .catch(() => setDirFailed(true));
  }, [orgId, headers]);

  async function approve() {
    if (!sponsorId) { setErr(t("plans_approve_need_sponsor")); return; }
    setSaving(true);
    setErr(null);
    try {
      const body: Record<string, string> = { sponsorUserId: sponsorId };
      if (partnerId && partnerId !== plan.partnerDepartmentId) body.partnerDepartmentId = partnerId;
      if (managerId) body.managerUserId = managerId;
      const res = await fetch(`${API_BASE}/plans/${orgId}/${plan.id}/approve`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error();
      onApproved();
    } catch {
      setErr(t("plans_action_error"));
      setSaving(false);
    }
  }

  const watch = lang === "ar" ? plan.watchForAr : plan.watchForEn;
  const selectCls = "mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-gray-500 focus:outline-none";
  const name = (u: Person) => personName(u) ?? u.id;

  return (
    <Modal onClose={onClose} wide>
      <div className="border-b border-gray-100 p-6">
        <p className="text-xs text-gray-500">
          {t("plans_approve_title")} · {deptName(plan.department, lang) ?? t("plans_all_departments")}
        </p>
        <h3 className="mt-1 text-lg font-bold text-gray-900">{pick(plan, "title", lang)}</h3>
      </div>

      <div className="max-h-[55vh] space-y-6 overflow-y-auto p-6 text-sm">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("plans_approve_intro")}</h4>
          <p className="mt-1 leading-relaxed text-gray-800">{pick(plan, "intro", lang)}</p>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("plans_approve_done_when")}</h4>
          <p className="mt-1 leading-relaxed text-gray-800">{pick(plan, "doneWhen", lang)}</p>
        </div>
        {watch.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("plans_approve_watch")}</h4>
            <ul className="mt-1 list-disc space-y-1 ps-5 text-gray-800">
              {watch.map((w, i) => <li key={i}>{w.text}</li>)}
            </ul>
          </div>
        )}
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("plans_approve_steps")}</h4>
          <ol className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200">
            {plan.steps.map((s) => (
              <li key={s.id} className="flex gap-3 p-3">
                <span className="w-5 shrink-0 text-gray-400">{s.order}</span>
                <div className="min-w-0">
                  <p className="font-semibold text-gray-900">{pick(s, "title", lang)}</p>
                  <p className="text-xs text-gray-500">
                    {[pick(s, "when", lang), t(`plans_owner_${s.ownerRole}` as TranslationKey), fill(t("plans_day_offset"), { n: s.dueOffsetDays })].join(" · ")}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <div className="space-y-4 border-t border-gray-100 p-6 text-sm">
        <label className="block">
          <span className="font-semibold text-gray-800">{t("plans_approve_sponsor")}</span>
          <select value={sponsorId} onChange={(e) => setSponsorId(e.target.value)} className={selectCls} disabled={!dir}>
            <option value="">{t("plans_approve_sponsor_ph")}</option>
            {dir?.users.map((u) => <option key={u.id} value={u.id}>{name(u)}</option>)}
          </select>
        </label>
        {plan.departmentId && plan.partnerDepartmentId !== null && (
          <label className="block">
            <span className="font-semibold text-gray-800">{t("plans_approve_partner")}</span>
            <select value={partnerId} onChange={(e) => setPartnerId(e.target.value)} className={selectCls} disabled={!dir}>
              {dir?.departments
                .filter((d) => d.id !== plan.departmentId)
                .map((d) => <option key={d.id} value={d.id}>{deptName(d, lang)}</option>)}
            </select>
          </label>
        )}
        {hasManagerSteps && (
          <label className="block">
            <span className="font-semibold text-gray-800">{t("plans_approve_manager")}</span>
            <select value={managerId} onChange={(e) => setManagerId(e.target.value)} className={selectCls} disabled={!dir}>
              <option value="">{t("plans_approve_manager_auto")}</option>
              {dir?.users
                .filter((u) => u.role === "MANAGER")
                .map((u) => <option key={u.id} value={u.id}>{name(u)}</option>)}
            </select>
          </label>
        )}
        <p className="text-xs text-gray-500">{t("plans_approve_due_note")}</p>
        {(err || dirFailed) && <p className="text-sm text-gray-800">{err ?? t("plans_action_error")}</p>}
      </div>

      <div className="flex justify-end gap-2 border-t border-gray-100 p-4">
        <button onClick={onClose} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50">
          {t("plans_approve_cancel")}
        </button>
        <button
          onClick={approve}
          disabled={saving || !dir}
          className="rounded-lg bg-forest px-4 py-2 text-sm font-semibold text-white hover:bg-forest-hover disabled:opacity-60"
        >
          {saving ? t("plans_approving") : t("plans_approve_btn")}
        </button>
      </div>
    </Modal>
  );
}
