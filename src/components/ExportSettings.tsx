import { FolderOpen, PanelRightClose } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { getEntitlements } from "../lib/entitlements";
import { estimateSize, formatBytes, formatDuration, parseDurationInput } from "../lib/format";
import { DURATION_PRESETS, type Settings } from "../state/useSettings";
import { Button, Field, InfoTip, Segmented, Slider, Switch, Tooltip } from "./ui";
import { useI18n } from "../i18n";
import "./ExportSettings.css";

interface Props {
  settings: Settings;
  update: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  maxCrossfade: number;
  shortestTrack: { name: string; duration: number } | null;
  fileName: string;
  onFileName: (v: string) => void;
  onChooseFolder: () => void;
  folderMissing: boolean;
  disabled: boolean;
  onDurationValidity: (valid: boolean) => void;
  onCollapse: () => void;
  range: { from: number; to: number } | null;
  useRange: boolean;
  onUseRange: (v: boolean) => void;
}

export const MIN_CUSTOM_MINUTES = 1;

export function ExportSettings({ settings, update, maxCrossfade, shortestTrack, fileName, onFileName, onChooseFolder, folderMissing, disabled, onDurationValidity, onCollapse, range, useRange, onUseRange }: Props) {
  const ent = getEntitlements();
  const { t } = useI18n();
  const ids = { custom: useId(), name: useId(), bitrate: useId() };
  // Whole minutes show as "30", anything else as "30:20".
  const showMinutes = (m: number) => (Math.abs(m - Math.round(m)) < 1e-6 ? String(Math.round(m)) : formatDuration(Math.round(m * 60)));
  const [customText, setCustomText] = useState(showMinutes(settings.durationMinutes));
  // Set while the user types here, so their text is not overwritten mid-edit.
  const typingCustom = useRef(false);
  // Follow changes made elsewhere (presets, the TOTAL field).
  useEffect(() => {
    if (!typingCustom.current) setCustomText(showMinutes(settings.durationMinutes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.durationMinutes, settings.customDuration]);

  const customSecs = parseDurationInput(customText);
  const customNum = customSecs === null ? NaN : customSecs / 60;
  const customInvalid =
    settings.customDuration && (!Number.isFinite(customNum) || customNum < MIN_CUSTOM_MINUTES || customNum > ent.maxMixMinutes);
  useEffect(() => onDurationValidity(!customInvalid), [customInvalid, onDurationValidity]);
  const xf = Math.min(settings.crossfade, maxCrossfade);
  const clamped = settings.crossfade > maxCrossfade;
  const size = estimateSize(range && useRange ? range.to - range.from : settings.durationMinutes * 60, settings.format, settings.mp3Bitrate, settings.wavBitDepth, settings.sampleRate);

  return (
    <section className="panel export-settings" aria-labelledby="export-settings-title">
      <div className="panel__head">
        <h2 id="export-settings-title" className="panel__title">{t("exp.title")}</h2>
        <Tooltip content={t("exp.collapse")}>
          <Button variant="ghost" size="sm" icon={<PanelRightClose size={15} />} aria-label={t("exp.collapse")} onClick={onCollapse} />
        </Tooltip>
      </div>
      <div className="export-settings__body">
        <Field
          label={t("exp.render")}
          tip={t("exp.renderTip")}
          hint={!range ? t("exp.renderHint") : undefined}
        >
          <Segmented
            label={t("exp.renderArea")}
            value={range && useRange ? "range" : "all"}
            onChange={(v) => onUseRange(v === "range")}
            options={[
              { value: "all", label: t("exp.wholeMix"), disabled },
              { value: "range", label: range ? t("exp.rangeLabel", { from: formatDuration(range.from), to: formatDuration(range.to) }) : t("arr.range"), disabled: disabled || !range },
            ]}
          />
        </Field>

        <fieldset className="field" disabled={disabled}>
          <legend className="field__label">{t("exp.duration")}</legend>
          <div className="chips" role="radiogroup" aria-label={t("exp.duration")}>
            {DURATION_PRESETS.map((m) => {
              const on = !settings.customDuration && settings.durationMinutes === m;
              return (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`chip${on ? " is-active" : ""}`}
                  onClick={() => {
                    update("customDuration", false);
                    update("durationMinutes", m);
                  }}
                >
                  <span className="tnum">{m}</span>
                  <span className="chip__unit">{t("exp.min")}</span>
                </button>
              );
            })}
            <button
              type="button"
              role="radio"
              aria-checked={settings.customDuration}
              className={`chip chip--wide${settings.customDuration ? " is-active" : ""}`}
              onClick={() => update("customDuration", true)}
            >
              {t("exp.custom")}
            </button>
          </div>
          {settings.customDuration && (
            <div className="custom-duration">
              <input
                id={ids.custom}
                className={`input input--num tnum${customInvalid ? " is-invalid" : ""}`}
                inputMode="text"
                value={customText}
                aria-label={t("exp.customAria")}
                aria-invalid={customInvalid}
                autoFocus
                onChange={(e) => {
                  const v = e.target.value.replace(/[^\d:.,]/g, "").slice(0, 8);
                  typingCustom.current = true;
                  setCustomText(v);
                  const secs = parseDurationInput(v);
                  const n = secs === null ? NaN : Math.round((secs / 60) * 1000) / 1000;
                  if (n >= MIN_CUSTOM_MINUTES && n <= ent.maxMixMinutes) update("durationMinutes", n);
                }}
                onBlur={() => {
                  typingCustom.current = false;
                  if (!customInvalid) setCustomText(showMinutes(settings.durationMinutes));
                }}
              />
              <span className="custom-duration__unit">{t("exp.minutes")}</span>
              <span className="custom-duration__echo tnum">{!customInvalid && formatDuration(customNum * 60)}</span>
            </div>
          )}
          {customInvalid && (
            <div className="field__hint is-error" role="alert">
              {t("exp.durationError", { min: MIN_CUSTOM_MINUTES, max: ent.maxMixMinutes })}
            </div>
          )}
        </fieldset>

        <Field
          label={t("exp.crossfade")}
          tip={
            <>
              <strong>{t("arr.equalPower")}</strong> {t("exp.crossfadeTip")}
            </>
          }
          hint={
            clamped && shortestTrack ? (
              <>{t("exp.crossfadeLimited", { max: maxCrossfade, name: shortestTrack.name, duration: formatDuration(shortestTrack.duration) })}</>
            ) : undefined
          }
        >
          <div className="slider-row">
            <Slider
              label={t("exp.crossfadeAria")}
              min={0}
              max={Math.max(1, Math.min(30, maxCrossfade))}
              value={xf}
              valueText={t("exp.seconds", { n: xf })}
              onChange={(v) => update("crossfade", v)}
              disabled={disabled || maxCrossfade === 0}
            />
            <output className="slider-row__value tnum">{t("exp.seconds", { n: xf })}</output>
          </div>
        </Field>

        <div className="field">
          <div className="field__label">
            <span>{t("exp.volume")}</span>
            <InfoTip label={t("exp.volume")}>{t("exp.volumeTip")}</InfoTip>
          </div>
          <div className="slider-row">
            <Slider
              label={t("exp.masterVolume")}
              min={-12}
              max={12}
              step={0.5}
              value={settings.masterGainDb}
              valueText={`${settings.masterGainDb} dB`}
              onChange={(v) => update("masterGainDb", v)}
              disabled={disabled}
            />
            <output className="slider-row__value tnum">
              {settings.masterGainDb > 0 ? "+" : ""}
              {settings.masterGainDb} dB
            </output>
          </div>
          <div className="field__label field__label--split">
            <span>{t("exp.matchLoudness")}</span>
            <Switch label={t("exp.matchLoudness")} checked={settings.matchLoudness} onChange={(v) => update("matchLoudness", v)} disabled={disabled} />
          </div>
          <div className="field__hint">{t("exp.matchLoudnessHint")}</div>
        </div>

        <Field label={t("exp.format")}>
          <Segmented
            label={t("exp.formatAria")}
            value={settings.format}
            onChange={(v) => update("format", v)}
            options={[
              { value: "mp3", label: "MP3", disabled: disabled || !ent.formats.includes("mp3") },
              { value: "wav", label: "WAV", disabled: disabled || !ent.formats.includes("wav") },
            ]}
          />
        </Field>

        {settings.format === "mp3" ? (
          <Field label={t("exp.bitrate")} htmlFor={ids.bitrate}>
            <select id={ids.bitrate} className="input select tnum" value={settings.mp3Bitrate} disabled={disabled} onChange={(e) => update("mp3Bitrate", Number(e.target.value))}>
              {ent.mp3Bitrates.map((b) => (
                <option key={b} value={b}>
                  {b} kbps{b === 320 ? ` — ${t("exp.best")}` : b === 192 ? ` — ${t("exp.balanced")}` : b === 128 ? ` — ${t("exp.smallest")}` : ""}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label={t("exp.bitDepth")}>
            <Segmented
              label={t("exp.bitDepth")}
              value={String(settings.wavBitDepth) as "16" | "24"}
              onChange={(v) => update("wavBitDepth", Number(v) as 16 | 24)}
              options={[
                { value: "16", label: "16-bit", disabled },
                { value: "24", label: "24-bit", disabled },
              ]}
            />
          </Field>
        )}

        <Field label={t("exp.fadeIn")} hint={t("exp.fadeHint")}>
          <div className="slider-row">
            <Slider
              label={t("exp.fadeIn")}
              min={0}
              max={60}
              value={settings.fadeInSeconds}
              valueText={t("exp.seconds", { n: settings.fadeInSeconds })}
              onChange={(v) => update("fadeInSeconds", v)}
              disabled={disabled}
            />
            <output className="slider-row__value tnum">{t("exp.seconds", { n: settings.fadeInSeconds })}</output>
          </div>
        </Field>

        <div className="field">
          <div className="field__label field__label--split">
            <span id="fade-label">{t("exp.fadeOut")}</span>
            <Switch label={t("exp.fadeOut")} checked={settings.fadeOutEnabled} onChange={(v) => update("fadeOutEnabled", v)} disabled={disabled} />
          </div>
          {settings.fadeOutEnabled && (
            <div className="slider-row">
              <Slider
                label={t("exp.fadeOutAria")}
                min={2}
                max={60}
                value={settings.fadeOutSeconds}
                valueText={t("exp.seconds", { n: settings.fadeOutSeconds })}
                onChange={(v) => update("fadeOutSeconds", v)}
                disabled={disabled}
              />
              <output className="slider-row__value tnum">{t("exp.seconds", { n: settings.fadeOutSeconds })}</output>
            </div>
          )}
        </div>

        <Field label={t("exp.folder")} hint={folderMissing ? <span className="is-error">{t("exp.folderMissing")}</span> : undefined}>
          <div className="folder-row">
            <span className={`folder-row__path${!settings.folder ? " is-empty" : ""}`} title={settings.folder ?? undefined}>
              {settings.folder ?? t("exp.noFolder")}
            </span>
            <Button variant="secondary" size="sm" icon={<FolderOpen size={14} />} onClick={onChooseFolder} disabled={disabled}>
              {t("exp.change")}
            </Button>
          </div>
        </Field>

        <Field label={t("exp.fileName")} htmlFor={ids.name} hint={<span className="tnum">.{settings.format} · {t("exp.approx", { size: formatBytes(size) })}</span>}>
          <input
            id={ids.name}
            className="input"
            value={fileName}
            maxLength={120}
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => onFileName(e.target.value)}
          />
        </Field>
      </div>
    </section>
  );
}
