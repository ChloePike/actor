import { EXPORT_TABLES, type ExportTable } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { adminDownload } from "../lib/api.ts";
import { Button, Modal, SegmentedControl, TextField } from "../ui/index.ts";
import { ErrorLine } from "./States.tsx";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;

/** CSV of the daily stats or the model cost tables for a range of UTC days */
export function ExportSheet({ from: initialFrom, to: initialTo, onClose }: { from: string; to: string; onClose: () => void }) {
  const t = useT();
  const [table, setTable] = useState<ExportTable>("stats");
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  const valid = DAY.test(from) && DAY.test(to) && days >= 0 && days < MAX_DAYS;
  const download = useMutation({ mutationFn: () => adminDownload("/dashboard/export", { table, from, to }, `${table}_${from}_${to}.csv`) });
  return (
    <Modal
      title={t("admin.export.title")}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button icon="export" disabled={!valid} loading={download.isPending} onClick={() => download.mutate()}>{t("admin.export.download")}</Button>
        </>
      }
    >
      <SegmentedControl items={EXPORT_TABLES.map((k) => ({ key: k, label: t(`admin.export.table.${k}`) }))} value={table} onChange={setTable} />
      <div className="adm-pair">
        <TextField label={t("admin.export.from")} type="date" value={from} onChange={setFrom} />
        <TextField label={t("admin.export.to")} type="date" value={to} onChange={setTo} />
      </div>
      <p className="adm-hint">{t("admin.export.hint", { n: MAX_DAYS })}</p>
      <ErrorLine error={download.error} />
    </Modal>
  );
}
