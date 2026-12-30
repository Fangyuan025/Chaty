import { useEsc } from "../lib/focus";
import { useI18n } from "../lib/i18n";
import { Icon } from "./Icon";
import type { ModelInfo } from "../lib/ipc";
import { fmtGbFromMb } from "../lib/fmt";
import { ROLE_KEY } from "./ImageComponentsModal";

/** Top-right popover with the probed GGUF metadata for the loaded model. */
export function ModelInfoPanel({
  model,
  onClose,
}: {
  model: ModelInfo | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  useEsc(onClose);

  const cap = (on: boolean) =>
    on ? <span className="mi-cap on"><Icon name="check" size={12} strokeWidth={2.4} /></span> : <span className="mi-cap off">—</span>;

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="titlebar-pop hw-panel" onClick={(e) => e.stopPropagation()}>
        <div className="settings-title">{t("miTitle")}</div>
        {!model ? (
          <div className="hw-loading">{t("miNoModel")}</div>
        ) : (
          <div className="hw-list">
            <div className="hw-row">
              <span className="hw-k">{t("miName")}</span>
              <span className="hw-v">{model.modelName || model.name}</span>
            </div>
            {model.arch && (
              <div className="hw-row">
                <span className="hw-k">{t("miArch")}</span>
                <span className="hw-v">{model.arch}</span>
              </div>
            )}
            {model.paramsB != null && (
              <div className="hw-row">
                <span className="hw-k">{t("miParams")}</span>
                <span className="hw-v">{model.paramsB.toFixed(2)} B</span>
              </div>
            )}
            {model.quant && (
              <div className="hw-row">
                <span className="hw-k">{t("miQuant")}</span>
                <span className="hw-v">{model.quant}</span>
              </div>
            )}
            {model.sizeMb != null && (
              <div className="hw-row">
                <span className="hw-k">{t("miSize")}</span>
                <span className="hw-v">{fmtGbFromMb(model.sizeMb)}</span>
              </div>
            )}
            {model.kind === "music" && model.music ? (
              <>
                <div className="hw-row">
                  <span className="hw-k">{t("miMusicFamily")}</span>
                  <span className="hw-v">{model.music.familyName}</span>
                </div>
                <div className="hw-row">
                  <span className="hw-k">{t("miEngine")}</span>
                  <span className="hw-v">
                    {model.backend}
                    <small> · {model.music.onCpu ? "CPU" : model.music.device || "GPU"}</small>
                  </span>
                </div>
                <div className="hw-row">
                  <span className="hw-k">{t("miMusicCan")}</span>
                  <span className="hw-v">
                    {[
                      model.music.spec.lyrics ? t("musModeSong") : null,
                      model.music.spec.instrumentalLyrics != null || !model.music.spec.lyrics ? t("musModeInstrumental") : null,
                      model.music.spec.planning ? t("musModeScore") : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                {model.music.components.length > 0 && <div className="hw-divider" />}
                {model.music.components
                  .filter((c) => c.role !== "config")
                  .map((c) => (
                    <div key={c.file} className="hw-row">
                      <span className="hw-k">{t(c.role === "vae" ? "musRoleVae" : c.role === "tokenizer" ? "musRoleTokenizer" : "musRoleWeights")}</span>
                      <span className="hw-v mi-file" title={c.file}>
                        {c.file}
                      </span>
                    </div>
                  ))}
              </>
            ) : model.kind === "image" && model.image ? (
              <>
                {model.image.engineVersion &&
                  model.image.engineVersion.toLowerCase().replace(/[^a-z0-9]/g, "") !==
                    model.image.familyName.toLowerCase().replace(/[^a-z0-9]/g, "") && (
                  <div className="hw-row">
                    <span className="hw-k">{t("miImageEngine")}</span>
                    <span className="hw-v">{model.image.engineVersion}</span>
                  </div>
                )}
                <div className="hw-row">
                  <span className="hw-k">{t("miEngine")}</span>
                  <span className="hw-v">
                    {model.backend}
                    <small> · {model.image.onCpu ? "CPU" : model.image.device || "GPU"}</small>
                  </span>
                </div>
                <div className="hw-row">
                  <span className="hw-k">{t("miImageDefaults")}</span>
                  <span className="hw-v">
                    {model.image.defaults.baseSize}² · {t("imgStepsN", { n: model.image.defaults.steps })} · CFG {model.image.defaults.cfgScale}
                  </span>
                </div>
                <div className="hw-divider" />
                {model.image.components.map((c) => (
                  <div key={c.role} className="hw-row">
                    <span className="hw-k">{t(ROLE_KEY[c.role])}</span>
                    <span className="hw-v mi-file" title={c.path}>
                      {c.path.split(/[/\\]/).pop()}
                    </span>
                  </div>
                ))}
                <div className="hw-row">
                  <span className="hw-k">{t("miImageEdit")}</span>
                  {cap(model.image.edits)}
                </div>
              </>
            ) : (
            <>
            <div className="hw-row">
              <span className="hw-k">{t("miContext")}</span>
              <span className="hw-v">
                {model.nCtx?.toLocaleString() ?? "?"}
                {model.nCtxTrain ? (
                  <small> / {model.nCtxTrain.toLocaleString()} {t("miTrained")}</small>
                ) : null}
              </span>
            </div>
            {model.nLayer != null && (
              <div className="hw-row">
                <span className="hw-k">{t("miLayers")}</span>
                <span className="hw-v">{model.nLayer}</span>
              </div>
            )}
            {model.nEmbd != null && (
              <div className="hw-row">
                <span className="hw-k">{t("miEmbed")}</span>
                <span className="hw-v">{model.nEmbd}</span>
              </div>
            )}
            {model.backend && (
              <div className="hw-row">
                <span className="hw-k">{t("miEngine")}</span>
                <span className="hw-v">{model.backend}</span>
              </div>
            )}
            <div className="hw-divider" />
            <div className="hw-row">
              <span className="hw-k">{t("miTemplate")}</span>
              {cap(model.hasChatTemplate)}
            </div>
            <div className="hw-row">
              <span className="hw-k">{t("miThinking")}</span>
              {model.thinkOnly ? (
                <span className="mi-cap on word" title={t("thinkAlways")}>{t("thinkAlwaysShort")}</span>
              ) : (
                cap(model.supportsThinking)
              )}
            </div>
            <div className="hw-row">
              <span className="hw-k">{t("miTools")}</span>
              {cap(model.supportsTools)}
            </div>
            <div className="hw-row">
              <span className="hw-k">{t("miVision")}</span>
              {/* It has an encoder, and that did not load. */}
              {model.multimodal && !model.visionReady ? (
                <span className="mi-cap off word" title={t("mmprojFailed")}>{t("miVisionFailed")}</span>
              ) : (
                cap(model.visionReady)
              )}
            </div>
            </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
