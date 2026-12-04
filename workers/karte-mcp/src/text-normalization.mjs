/** @param {string} value */
export const trim = (value) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
/** @param {string} value */
export const lower = (value) => value.replace(/Σ/g, "σ").replace(/İ/g, "i").toLowerCase();
/** @param {string} value */
export const normalize = (value) => lower(trim(value));
