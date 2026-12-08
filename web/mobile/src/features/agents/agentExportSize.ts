import {formatNumber} from "@agenta/i18n"

const KIB = 1024
const MIB = 1024 * 1024

/** A byte count in binary units, the units the server's limits use. */
export const formatExportSize = (bytes: number): string => {
    if (bytes < KIB) return `${formatNumber(bytes)} B`
    if (bytes < MIB) return `${formatNumber(bytes / KIB, {maximumFractionDigits: 1})} KiB`
    return `${formatNumber(bytes / MIB, {maximumFractionDigits: 1})} MiB`
}
