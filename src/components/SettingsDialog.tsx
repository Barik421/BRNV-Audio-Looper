import { AlertCircle, CheckCircle2, FileText, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { LANGS, LANGUAGE_NAMES, systemLanguage, useI18n, type LanguageSetting } from "../i18n";
import type { EngineStatus } from "../lib/types";
import type { Settings } from "../state/useSettings";
import { AppIcon } from "./AppIcon";
import { Button, Field, Segmented, Switch } from "./ui";

interface Props {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  update: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  onReset: () => void;
  engine: EngineStatus | null;
  version: string;
  onOpenLicenses: () => void;
}

export function SettingsDialog({ open, onClose, settings, update, onReset, engine, version, onOpenLicenses }: Props) {
  const { t, tb } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="settings-title" onClose={onClose} onCancel={onClose}>
      <div className="dialog__head">
        <h2 id="settings-title" className="dialog__title">
          {t("set.title")}
        </h2>
        <Button variant="ghost" size="sm" icon={<X size={15} />} aria-label={t("set.close")} onClick={onClose} />
      </div>
      <div className="dialog__body">
        <Field label={t("set.language")} htmlFor="lang-select">
          <select
            id="lang-select"
            className="input select"
            value={settings.language}
            onChange={(e) => update("language", e.target.value as LanguageSetting)}
          >
            <option value="system">
              {t("set.languageSystem")} — {LANGUAGE_NAMES[systemLanguage()]}
            </option>
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {LANGUAGE_NAMES[l]}
              </option>
            ))}
          </select>
        </Field>

        <Field label={t("set.sampleRate")} hint={t("set.sampleRateHint")}>
          <Segmented
            label={t("set.sampleRate")}
            value={String(settings.sampleRate) as "44100" | "48000"}
            onChange={(v) => update("sampleRate", Number(v) as 44100 | 48000)}
            options={[
              { value: "44100", label: "44.1 kHz" },
              { value: "48000", label: "48 kHz" },
            ]}
          />
        </Field>

        <div className="field">
          <div className="field__label field__label--split">
            <span>{t("set.autosave")}</span>
            <Switch label={t("set.autosave")} checked={settings.autosave} onChange={(v) => update("autosave", v)} />
          </div>
          <div className="field__hint">{t("set.autosaveHint")}</div>
          <div className="field__label field__label--split" style={{ marginTop: 10 }}>
            <span>{t("set.reopenLast")}</span>
            <Switch label={t("set.reopenLast")} checked={settings.reopenLast} onChange={(v) => update("reopenLast", v)} />
          </div>
          <div className="field__hint">{t("set.reopenLastHint")}</div>
        </div>

        <div className="field">
          <div className="field__label">{t("set.engine")}</div>
          <div className={`engine-status${engine?.available ? " is-ok" : " is-bad"}`}>
            {engine?.available ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            <span>
              {engine ? (engine.available ? t("set.engineReady", { version: engine.ffmpegVersion ?? "" }) : tb(engine.message ?? "")) : t("set.checking")}
            </span>
          </div>
        </div>

        <div className="about">
          <AppIcon size={36} />
          <div>
            <div className="about__name">BRNV Audio Looper</div>
            <div className="about__meta tnum">{t("set.about", { version })}</div>
          </div>
        </div>
        <p className="about__legal">{t("set.legal")}</p>
      </div>
      <div className="dialog__foot">
        <Button variant="ghost" icon={<FileText size={14} />} onClick={onOpenLicenses}>
          {t("set.licenses")}
        </Button>
        <span className="dialog__spacer" />
        <Button variant="ghost" onClick={onReset}>
          {t("set.reset")}
        </Button>
        <Button variant="primary" onClick={onClose}>
          {t("set.done")}
        </Button>
      </div>
    </dialog>
  );
}
