import { ListOrdered, RefreshCw, Shuffle, Sparkles } from "lucide-react";
import { useI18n } from "../i18n";
import type { PlaybackMode } from "../lib/types";
import { Button, InfoTip, Segmented, Tooltip } from "./ui";

/** Compact one-line mode bar; the mode description lives in the info tooltip. */
export function ModePanel({
  mode,
  onChange,
  onReshuffle,
  trackCount,
  customOrder,
}: {
  mode: PlaybackMode;
  onChange: (m: PlaybackMode) => void;
  onReshuffle: () => void;
  trackCount: number;
  customOrder: boolean;
}) {
  const { t } = useI18n();
  const canShuffle = mode !== "sequential" && trackCount > 1;
  return (
    <section className="panel mode-bar" aria-labelledby="mode-title">
      <h2 id="mode-title" className="mode-bar__title">
        {t("mode.title")}
      </h2>
      <div className="mode-bar__control">
        <Segmented<PlaybackMode>
          label={t("mode.title")}
          value={mode}
          onChange={onChange}
          options={[
            { value: "sequential", label: t("mode.sequential"), icon: <ListOrdered size={14} /> },
            { value: "random", label: t("mode.random"), icon: <Shuffle size={14} /> },
            { value: "smart", label: t("mode.smart"), icon: <Sparkles size={14} /> },
          ]}
        />
      </div>
      <InfoTip label={t("mode.title")}>
        {customOrder ? <strong>{t("mode.custom")}. </strong> : null}
        {t(`mode.desc.${mode}`)}
      </InfoTip>
      <Tooltip content={canShuffle ? t("mode.reshuffleTip") : mode === "sequential" ? t("mode.reshuffleSequential") : t("mode.reshuffleNeedTwo")}>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={14} />} onClick={onReshuffle} disabled={!canShuffle}>
          {t("mode.reshuffle")}
        </Button>
      </Tooltip>
    </section>
  );
}
