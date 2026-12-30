import { useEffect, useMemo, useRef, useState } from "react";
import { useDialogFocus, useEsc } from "../lib/focus";
import { createPortal } from "react-dom";
import { platform } from "@tauri-apps/plugin-os";
import { useI18n } from "../lib/i18n";
import { hfErrorText } from "../lib/hfError";
import { fmtTime } from "../lib/eta";
import {
  getHardwareInfo,
  hfModelDetail,
  isCutShort,
  listModels,
  modelFolderFor,
  type HardwareInfo,
  type ModelEntry,
} from "../lib/ipc";
import { dlCancel, onDownloadDone, useDownloads, type DlTask } from "../lib/downloads";
import { runStoreDownload } from "../lib/storeDownload";
import {
  budgetGb,
  buildsThatFit,
  defaultBuild,
  plan,
  runGb,
  type Build,
  type Cap,
  type SetupKind,
  type SetupModel,
} from "../lib/setupCatalog";
import { Icon } from "./Icon";
import { Select } from "./Select";

/** What a capability is called and drawn with on a card. */
const CAPS: Record<Cap, { key: string; icon: string }> = {
  code: { key: "suCapCode", icon: "code" },
  vision: { key: "suCapVision", icon: "eye" },
  think: { key: "suCapThink", icon: "sparkle" },
  zh: { key: "suCapZh", icon: "chat" },
  multi: { key: "suCapMulti", icon: "globe" },
  long: { key: "suCapLong", icon: "page" },
  fast: { key: "suCapFast", icon: "bolt" },
  design: { key: "suCapDesign", icon: "pencil" },
  draw: { key: "suCapDraw", icon: "image" },
  edit: { key: "suCapEdit", icon: "pencil" },
  sing: { key: "suCapSing", icon: "mic" },
  instrumental: { key: "suCapInstrumental", icon: "music" },
};

/** The store's task for a build: the same id a "Get" in the store gives it,
 *  so a download started here shows there and the other way round. */
const taskIdOf = (b: Build) => `store:${b.repo}:${b.format === "mlx" ? "mlx" : b.quant}`;

/** The installed copy of a build, when there is one. */
function installedPath(b: Build, models: ModelEntry[]): string | null {
  if (b.format === "mlx") {
    const tail = `/${b.repo.split("/").pop()}`;
    return models.find((e) => e.format === "mlx" && e.path.replace(/[/\\]+$/, "").endsWith(tail))?.path ?? null;
  }
  const folder = `/${modelFolderFor(b.repo)}/`;
  // "small · Q8_0": the variant and the quantization both in the file's name.
  const parts = b.quant.split(" · ").map((x) => x.toUpperCase());
  return (
    models.find((e) => {
      const p = e.path.replace(/\\/g, "/");
      return e.format !== "mlx" && p.includes(folder) && parts.every((x) => p.toUpperCase().includes(x));
    })?.path ?? null
  );
}

const gb = (n: number) => (n >= 10 ? n.toFixed(0) : n.toFixed(1));

export function SetupModal({
  onClose,
  onLoad,
  onOpenStore,
}: {
  onClose: () => void;
  /** Load a downloaded model (path) and close. */
  onLoad: (path: string) => void;
  /** Close and open the model store (community models beyond the picks). */
  onOpenStore: () => void;
}) {
  const { t, lang } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  useEsc(onClose);
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [mac] = useState(() => {
    try {
      return platform() === "macos";
    } catch {
      return false;
    }
  });
  const [kind, setKind] = useState<SetupKind>("chat");
  const [installed, setInstalled] = useState<ModelEntry[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [preparing, setPreparing] = useState<Record<string, boolean>>({});
  const [showAll, setShowAll] = useState(false);
  const downloads = useDownloads();

  useEffect(() => {
    getHardwareInfo().then(setHw).catch(() => setHw(null));
    const refresh = () => void listModels().then((m) => setInstalled(m.filter((x) => !isCutShort(x)))).catch(() => {});
    refresh();
    return onDownloadDone(refresh);
  }, []);

  const budget = hw ? budgetGb(hw, mac) : null;
  const memLine = useMemo(() => {
    if (!hw) return "";
    const ram = Math.round(hw.ramMb / 1024);
    const mem = mac
      ? t("suUnified").replace("{n}", String(ram))
      : hw.gpu && hw.gpu.kind === "discrete"
        ? `${t("suVram").replace("{n}", String(Math.round(hw.gpu.vramMb / 1024)))} · ${t("suRam").replace("{n}", String(ram))}`
        : t("suRam").replace("{n}", String(ram));
    return `${hw.gpu?.name ?? hw.cpu} · ${mem}`;
  }, [hw, mac, t]);

  const p = budget === null ? null : plan(kind, budget, mac);
  const rest = p ? (showAll ? p.more : p.more.slice(0, 5)) : [];

  const buildOf = (m: SetupModel): Build | null => {
    if (budget === null) return null;
    const fits = buildsThatFit(m, budget, mac);
    return fits.find((b) => `${b.format}:${b.quant}:${b.repo}` === picked[m.id]) ?? defaultBuild(m, budget, mac);
  };

  async function get(m: SetupModel, b: Build) {
    setErrors((e) => ({ ...e, [m.id]: "" }));
    setPreparing((s) => ({ ...s, [m.id]: true }));
    try {
      const detail = await hfModelDetail(b.repo, b.format);
      const qi = b.format === "mlx" ? 0 : detail.quants.findIndex((q) => q.label === b.quant);
      if (qi < 0 || !detail.quants[qi]) {
        setErrors((e) => ({ ...e, [m.id]: t("suBuildGone").replace("{repo}", b.repo) }));
        return;
      }
      void runStoreDownload(detail, qi);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErrors((x) => ({ ...x, [m.id]: hfErrorText(msg, t) || msg }));
    } finally {
      setPreparing((s) => ({ ...s, [m.id]: false }));
    }
  }

  const card = (m: SetupModel, lead: boolean) => {
    const b = buildOf(m);
    if (!b || budget === null) return null;
    const fits = buildsThatFit(m, budget, mac);
    const task: DlTask | undefined = downloads.find((d) => d.id === taskIdOf(b));
    const have = installedPath(b, installed) ?? (task?.state === "done" ? task.path ?? null : null);
    const need = runGb(m, b);
    const share = Math.min(1, need / budget);
    const err = errors[m.id] || (task?.state === "error" ? task.error ?? "" : "");
    return (
      <div key={m.id} className={`su-card${lead ? " lead" : ""}`}>
        <div className="su-card-head">
          <div className="su-card-id">
            <div className="su-name">{m.name}</div>
            <div className="su-maker">{m.maker}</div>
          </div>
          {lead && <span className="su-lead-tag">{t("suLead")}</span>}
        </div>
        <div className="su-best">
          <span className="su-best-label">{t("suGoodAt")}</span>
          {lang === "zh" ? m.bestZh : lang === "pt" ? m.bestPt : m.bestEn}
        </div>
        <div className="su-caps">
          {m.caps.map((c) => (
            <span key={c} className="su-cap">
              <Icon name={CAPS[c].icon} size={12} />
              {t(CAPS[c].key as never)}
            </span>
          ))}
        </div>
        <div className="su-fit" title={`${t("suNeed").replace("{n}", gb(need))} ${t("suOf").replace("{n}", gb(budget))}`}>
          <div className="su-fit-bar">
            <div className="su-fit-fill" style={{ width: `${Math.round(share * 100)}%` }} />
          </div>
          <span className="su-fit-text">
            {t("suNeed").replace("{n}", gb(need))} {t("suOf").replace("{n}", gb(budget))}
          </span>
        </div>
        <div className="su-actions">
          <Select
            className="su-build"
            ariaLabel={m.name}
            value={`${b.format}:${b.quant}:${b.repo}`}
            disabled={task?.state === "running"}
            onChange={(v) => setPicked((x) => ({ ...x, [m.id]: String(v) }))}
            options={fits.map((f) => ({
              value: `${f.format}:${f.quant}:${f.repo}`,
              label: `${f.label} · ${gb(f.gb)} GB`,
            }))}
          />
          {have ? (
            <button className="su-btn primary" onClick={() => onLoad(have)}>
              {t("suLoad")}
            </button>
          ) : task?.state === "running" ? (
            <div className="su-progress">
              <div className="su-progress-bar">
                <div className="su-progress-fill" style={{ width: `${task.total ? Math.round((task.done / task.total) * 100) : 0}%` }} />
              </div>
              <span className="su-progress-text">
                {task.total ? Math.round((task.done / task.total) * 100) : 0}%
                {task.waiting ? ` · ${t("dlWaiting")}` : ""}
                {task.eta !== null ? ` · ${t("etaLeft")} ~${fmtTime(task.eta)}` : ""}
              </span>
              <button className="dl-cancel" title={t("cancel")} aria-label={t("cancel")} onClick={() => void dlCancel(task.id)}>
                <Icon name="x" size={12} strokeWidth={2.2} />
              </button>
            </div>
          ) : (
            <button className={`su-btn${lead ? " primary" : ""}`} disabled={!!preparing[m.id]} onClick={() => void get(m, b)}>
              {preparing[m.id] ? t("suPreparing") : (
                <>
                  {lead && <Icon name="download" size={13} />}
                  {t("setupDownload")}
                </>
              )}
            </button>
          )}
        </div>
        {have && <div className="su-note">{t("suInstalled")}</div>}
        {err && <div className="setup-err">{err.slice(0, 400)}</div>}
      </div>
    );
  };

  return createPortal(
    // Only the close button closes it: a click beside the cards dismissed the
    // dialog mid-download (issue #18).
    <div className="preview-overlay">
      <div className="su-modal" ref={box} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
        <div className="su-head">
          <div>
            <div className="setup-title">{t("setupTitle")}</div>
            <div className="su-device">
              <Icon name="cpu" size={13} />
              <span>{memLine || "…"}</span>
              {budget !== null && <span className="su-budget">{t("suMemory").replace("{n}", gb(budget))}</span>}
            </div>
          </div>
          <button className="preview-close" onClick={onClose} title={t("close")} aria-label={t("close")}>
            <Icon name="x" size={12} strokeWidth={2.2} />
          </button>
        </div>
        <div className="su-tabs" role="tablist">
          {(
            [
              ["chat", "suTabChat", "chat"],
              ["image", "suTabImage", "image"],
              ["music", "suTabMusic", "music"],
            ] as const
          ).map(([k, key, icon]) => (
            <button
              key={k}
              role="tab"
              aria-selected={kind === k}
              className={`su-tab${kind === k ? " on" : ""}`}
              onClick={() => {
                setKind(k);
                setShowAll(false);
              }}
            >
              <Icon name={icon} size={14} />
              {t(key)}
            </button>
          ))}
        </div>
        <div className="su-body">
          {p && !p.lead && <div className="su-empty">{t("suNoneFit")}</div>}
          {p?.lead && card(p.lead, true)}
          {rest.length > 0 && <div className="su-grid">{rest.map((m) => card(m, false))}</div>}
          {p && p.more.length > 5 && (
            <button className="su-more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? t("suLess") : t("suMore").replace("{n}", String(p.more.length - 5))}
              <Icon name={showAll ? "chevron-up" : "chevron-down"} size={13} />
            </button>
          )}
        </div>
        <div className="setup-foot">
          <button className="setup-store-link" type="button" onClick={onOpenStore}>
            {t("setupStoreLink")} →
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
