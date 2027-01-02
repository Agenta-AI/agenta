/**
 * `LIFT` for a text of digits only ("0:03", "$0.04", "+2"): digits are as tall as capitals, so their
 * middle is higher than that of words. On the phone scale both are 13px.
 */
export const DIGIT_LIFT = {
    /** 12px */
    meta: "[translate:0_0.35px] in-data-[phone-scale]:[translate:0_-0.25px]",
    /** 13px */
    label: "[translate:0_-0.25px]",
} as const
