import { useEsc } from "../lib/focus";
import { useEffect, useState } from "react";
import { fmtGbFromMb } from "../lib/fmt";
import { useI18n } from "../lib/i18n";
import {
  getGpuUsage,
  getHardwareInfo,
  type GpuUsage,
  type HardwareInfo,
  type ModelInfo,
} from "../lib/ipc";

/** Top-right popover showing the machine's CPU / RAM / GPU and the current
 *  model's GPU‑acceleration status. */
export function HardwarePanel({
  model,
  onClose,
}: {
  model: ModelInfo | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  useEsc(onClose);
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [usage, setUsage] = useState<GpuUsage | null>(null);

  useEffect(() => {
    getHardwareInfo()
      .then(setHw)
      .catch(() => {});
  }, []);

  // Poll live VRAM usage while the panel is open.
  useEffect(() => {
    let alive = true;
    const tick = () =>
      getGpuUsage()
        .then((u) => {
          if (alive) setUsage(u);
        })
        .catch(() => {});
    tick();
    const id = setInterval(tick, 1500);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  // The GPU is named in its own row above; here only where the model's is
  // another one.
  const otherGpu = model?.gpuName && model.gpuName !== hw?.gpu?.name ? model.gpuName : null;

  const accel = () => {
    if (!model) return <span className="hw-accel off">{t("hwNoModel")}</span>;
    // The image engine places whole components, not layers: all of it on the
    // GPU unless it runs on the CPU.
    if (model.kind === "music") {
      return model.music?.onCpu ? (
        <span className="hw-accel off">{t("hwCpuOnly")}</span>
      ) : (
        <span className="hw-accel on">
          {t("hwImageGpu")}
          {otherGpu ? <small> · {otherGpu}</small> : null}
        </span>
      );
    }
    if (model.kind === "image") {
      return model.image?.onCpu ? (
        <span className="hw-accel off">{t("hwCpuOnly")}</span>
      ) : (
        <span className="hw-accel on">
          {t("hwImageGpu")}
          {otherGpu ? <small> · {otherGpu}</small> : null}
        </span>
      );
    }
    if (model.gpuLayers > 0) {
      return (
        <span className="hw-accel on">
          {t("hwLayersOn", { a: model.gpuLayers, b: model.nLayer ?? "?" })}
          {otherGpu ? <small> · {otherGpu}</small> : null}
        </span>
      );
    }
    return <span className="hw-accel off">{t("hwCpuOnly")}</span>;
  };

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="titlebar-pop hw-panel" onClick={(e) => e.stopPropagation()}>
        <div className="settings-title">{t("hwTitle")}</div>
        {hw ? (
          <div className="hw-list">
            <div className="hw-row">
              <span className="hw-k">{t("hwCpu")}</span>
              <span className="hw-v">
                {hw.cpu}
                <small> · {t("hwThreads", { n: hw.cpuThreads })}</small>
              </span>
            </div>
            <div className="hw-row">
              <span className="hw-k">{t("hwRam")}</span>
              <span className="hw-v">{fmtGbFromMb(hw.ramMb)}</span>
            </div>
            <div className="hw-row">
              <span className="hw-k">{t("hwGpu")}</span>
              <span className="hw-v">
                {hw.gpu ? (
                  <>
                    <span className="hw-gpu-name">{hw.gpu.name}</span>
                    {hw.gpu.kind === "integrated" ? (
                      <small className="hw-gpu-detail">
                        {t("hwGpuIntegrated")} · {t("hwGpuShared")}
                      </small>
                    ) : hw.gpu.kind === "discrete" ? (
                      <small className="hw-gpu-detail">
                        {t("hwGpuDedicated")}
                        {hw.gpu.dedicatedVramMb ? (
                          <> · {(hw.gpu.dedicatedVramMb / 1024).toFixed(1)} GiB VRAM</>
                        ) : null}
                      </small>
                    ) : (
                      <small className="hw-gpu-detail">
                        {fmtGbFromMb(hw.gpu.vramMb)}
                      </small>
                    )}
                  </>
                ) : t("hwNoGpu")}
              </span>
            </div>
            {usage && usage.totalMb > 0 && (
              <div className="hw-usage">
                <div className="hw-usage-head">
                  <span className="hw-k">{t("hwVram")}</span>
                  <span className="hw-v">
                    {(usage.usedMb / 1024).toFixed(1)} / {fmtGbFromMb(usage.totalMb)}
                  </span>
                </div>
                <div className="hw-bar">
                  <div
                    className="hw-bar-fill"
                    style={{
                      width: `${Math.min(100, Math.round((usage.usedMb / usage.totalMb) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            )}
            <div className="hw-row">
              <span className="hw-k">{t("hwBackend")}</span>
              <span className="hw-v">{hw.gpuBackend}</span>
            </div>
            <div className="hw-divider" />
            <div className="hw-row">
              <span className="hw-k">{t("hwAccel")}</span>
              {accel()}
            </div>
          </div>
        ) : (
          <div className="hw-loading">…</div>
        )}
      </div>
    </>
  );
}
