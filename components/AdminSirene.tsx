"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Piste = {
  siren: string;
  nom: string;
  enseignes: string[];
  ville: string;
  code_postal: string;
  activite: string | null;
  effectif: string;
  dirigeants: string[];
  actif: boolean;
  score: number;
  raisons: string[];
};

const STATUT: Record<string, string> = {
  a_faire: "À faire",
  identifiee: "Identifiée",
  a_preciser: "À préciser",
  introuvable: "Introuvable",
};

export function IdentBadge({ value }: { value: string }) {
  const cls =
    value === "identifiee"
      ? "bg-green-100 text-green-800"
      : value === "introuvable"
      ? "bg-red-100 text-red-800"
      : value === "a_preciser"
      ? "bg-amber-100 text-amber-800"
      : "bg-stone-100 text-stone-600";
  return <span className={`rounded-full px-2 py-0.5 text-xs ${cls}`}>{STATUT[value] ?? value}</span>;
}

/**
 * Diagnostic SIRENE (aucun enregistrement) + validation manuelle d'une piste
 * pour les comptes « à préciser » / « introuvables ».
 */
export default function AdminSirene({ pending }: { pending: any[] }) {
  const router = useRouter();
  const [form, setForm] = useState({ nom: "", ville: "", code_postal: "", dirigeant: "" });
  const [target, setTarget] = useState<any | null>(null);
  const [res, setRes] = useState<{ statut: string; resultats: number; pistes: Piste[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function diagnostic(f = form) {
    setLoading(true);
    setMsg(null);
    setRes(null);
    const r = await fetch("/api/admin/sirene", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "diagnostic", ...f }),
    });
    const j = await r.json().catch(() => ({}));
    setLoading(false);
    if (!r.ok) return setMsg(j.error ?? "Erreur");
    setRes(j);
  }

  function prefill(p: any) {
    const f = {
      nom: p.sirene?.indices?.nom ?? p.company_name ?? "",
      ville: p.sirene?.indices?.ville ?? p.city ?? "",
      code_postal: p.sirene?.indices?.code_postal ?? "",
      dirigeant: p.sirene?.indices?.dirigeant ?? p.contact_name ?? "",
    };
    setForm(f);
    setTarget(p);
    diagnostic(f);
  }

  async function attribuer(siren: string) {
    if (!target) return;
    if (!confirm(`Attribuer cette entreprise au compte « ${target.company_name} » ?`)) return;
    const r = await fetch("/api/admin/sirene", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "attribuer", profileId: target.id, siren }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return setMsg(j.error ?? "Erreur");
    setMsg(`Identifiée : ${j.nom}`);
    setTarget(null);
    router.refresh();
  }

  const input = "rounded-lg border border-stone-300 px-3 py-2 text-sm";

  return (
    <div className="mt-3 space-y-4">
      {pending.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-medium text-amber-900">
            Comptes à identifier ({pending.length})
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {pending.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <strong>{p.company_name || "(sans nom)"}</strong>
                <span className="text-stone-500">
                  {p.city ?? "—"} · {p.contact_name ?? "—"} · {p.email}
                </span>
                <IdentBadge value={p.identification} />
                {p.sirene?.essais != null && (
                  <span className="text-xs text-stone-500">{p.sirene.essais} essai(s) concierge</span>
                )}
                {p.sirene?.doublon && <span className="text-xs text-red-700">SIREN déjà inscrit : {p.sirene.doublon}</span>}
                <button
                  onClick={() => prefill(p)}
                  className="ml-auto rounded-lg border border-amber-400 px-3 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
                >
                  Examiner les pistes
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTarget(null);
          diagnostic();
        }}
        className="flex flex-wrap gap-2"
      >
        <input className={input} placeholder="Nom" value={form.nom} onChange={(e) => setForm({ ...form, nom: e.target.value })} />
        <input className={input} placeholder="Ville" value={form.ville} onChange={(e) => setForm({ ...form, ville: e.target.value })} />
        <input className={`${input} w-28`} placeholder="Code postal" value={form.code_postal} onChange={(e) => setForm({ ...form, code_postal: e.target.value })} />
        <input className={input} placeholder="Dirigeant" value={form.dirigeant} onChange={(e) => setForm({ ...form, dirigeant: e.target.value })} />
        <button disabled={loading} className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
          {loading ? "Recherche…" : "Diagnostic SIRENE"}
        </button>
      </form>
      {target && (
        <p className="text-sm text-stone-600">
          Pistes pour le compte <strong>{target.company_name}</strong> — cliquez « Attribuer » sur la bonne.
        </p>
      )}
      {msg && <p className="text-sm text-amber-800">{msg}</p>}

      {res && (
        <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
          <p className="px-4 py-2 text-sm">
            Verdict : <strong>{res.statut}</strong> · {res.resultats} résultat(s)
          </p>
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-xs uppercase text-stone-500">
              <tr>
                <th className="px-3 py-2">Score</th>
                <th className="px-3 py-2">Entreprise</th>
                <th className="px-3 py-2">SIREN</th>
                <th className="px-3 py-2">Siège</th>
                <th className="px-3 py-2">Activité</th>
                <th className="px-3 py-2">Dirigeants</th>
                <th className="px-3 py-2">Raisons</th>
                {target && <th className="px-3 py-2"></th>}
              </tr>
            </thead>
            <tbody>
              {res.pistes.map((p) => (
                <tr key={p.siren} className="border-t border-stone-100 align-top">
                  <td className="px-3 py-2 font-semibold">{p.score}</td>
                  <td className="px-3 py-2">
                    {p.nom}
                    {p.enseignes.length > 0 && <span className="block text-xs text-stone-400">{p.enseignes.join(", ")}</span>}
                    {!p.actif && <span className="block text-xs text-red-600">fermée</span>}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{p.siren}</td>
                  <td className="px-3 py-2">{p.code_postal} {p.ville}</td>
                  <td className="px-3 py-2 text-xs">{p.activite ?? "—"} · {p.effectif}</td>
                  <td className="px-3 py-2 text-xs">{p.dirigeants.join(", ") || "—"}</td>
                  <td className="px-3 py-2 text-xs">{p.raisons.join(", ") || "—"}</td>
                  {target && (
                    <td className="px-3 py-2">
                      <button
                        onClick={() => attribuer(p.siren)}
                        className="rounded-lg bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-500"
                      >
                        Attribuer
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
