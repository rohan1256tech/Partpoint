/** Amounts are shown to people as points. 1 point stands for 100 paise, which is how they are stored. */
export const points = (paise: number) => `${(paise / 100).toLocaleString('en-IN')} ${paise === 100 ? 'point' : 'points'}`;
