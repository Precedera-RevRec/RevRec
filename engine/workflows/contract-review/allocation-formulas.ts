// The one allocation routine every PO Schedule uses, as Excel formulas.
//
// A schedule holds one or more groups of rows (contracts). Each group shares one amount of
// consideration among its rows in proportion to their weights (column K: SSP times count), to the
// cent. Three helper columns carry the arithmetic so each step can be read on the sheet:
//   W  the row's unrounded share
//   X  that share rounded down to the cent
//   Y  the fraction of a cent lost in rounding down
// The cents left over go one each to the rows with the largest fractions (the earlier row on a tie),
// so the rows add up to the consideration exactly and no row can go negative.
//
// Rules shared by every path:
// - nothing is allocated until the consideration is a number and every row of the group has a
//   weight; a row is taken out by entering 0, never by leaving it blank;
// - when only one row takes part (the others are 0, or it is the only row), it receives the whole
//   consideration and needs no SSP.

/** Where a row's group is named: a cell such as "U5", or undefined when the schedule is one group. */
export interface GroupRef {
  first: number;
  last: number;
  cell?: string;
}

const col = (c: string, g: GroupRef) => `$${c}$${g.first}:$${c}$${g.last}`;
const inGroup = (g: GroupRef) => (g.cell ? `(${col('U', g)}=${g.cell})*` : '');

/** Rows in the group. */
export function rowCount(g: GroupRef): string {
  return g.cell ? `COUNTIF(${col('U', g)},${g.cell})` : `ROWS(${col('K', g)})`;
}
/** Rows of the group whose weight is a number. */
function numericCount(g: GroupRef): string {
  return g.cell ? `SUMPRODUCT((${col('U', g)}=${g.cell})*ISNUMBER(${col('K', g)}))` : `COUNT(${col('K', g)})`;
}
/** Rows of the group taken out with a weight of 0. */
function zeroCount(g: GroupRef): string {
  return g.cell ? `COUNTIFS(${col('U', g)},${g.cell},${col('K', g)},0)` : `COUNTIF(${col('K', g)},0)`;
}
function negativeCount(g: GroupRef): string {
  return g.cell ? `COUNTIFS(${col('U', g)},${g.cell},${col('K', g)},"<0")` : `COUNTIF(${col('K', g)},"<0")`;
}
/** Sum of a column over the group's rows. */
export function groupSum(c: string, g: GroupRef): string {
  return g.cell ? `SUMIF(${col('U', g)},${g.cell},${col(c, g)})` : `SUM(${col(c, g)})`;
}
/** Rows of the group that take part: all but those entered as 0. */
function participating(g: GroupRef): string {
  return `${rowCount(g)}-${zeroCount(g)}`;
}

/** True when the group's rows can be allocated: no negative weight, and either one row takes part or every row has a weight. */
export function rowsReady(g: GroupRef): string {
  return `AND(${negativeCount(g)}=0,OR(${participating(g)}=1,AND(${numericCount(g)}=${rowCount(g)},${groupSum('K', g)}>0)))`;
}

/** Column W: the row's unrounded share of `base`, or "" while the group cannot be allocated. */
export function rawShare(row: number, g: GroupRef, base: string): string {
  return `IF(NOT(AND(ISNUMBER(${base}),${rowsReady(g)})),"",IF(${participating(g)}=1,IF(AND(ISNUMBER(K${row}),K${row}=0),0,${base}),${base}*K${row}/${groupSum('K', g)}))`;
}
/** Column X: the share rounded down to the cent. */
export function flooredShare(row: number): string {
  return `IF(W${row}="","",ROUNDDOWN(W${row},2))`;
}
/** Column Y: the fraction of a cent rounded away, to six places so equal shares tie exactly. */
export function centFraction(row: number): string {
  return `IF(W${row}="","",ROUND((W${row}-X${row})*100,6))`;
}
/** Column M: the rounded-down share, plus one cent if the row is among those with the largest fractions. */
export function allocated(row: number, g: GroupRef, base: string): string {
  const x = col('Y', g);
  const ahead = `SUMPRODUCT(${inGroup(g)}(${x}>Y${row}))+SUMPRODUCT(${inGroup(g)}(${x}=Y${row})*(ROW(${x})<ROW()))`;
  const centsLeft = `ROUND((${base}-${groupSum('X', g)})*100,0)`;
  return `IF(W${row}="","",ROUND(X${row}+IF(${ahead}<${centsLeft},0.01,0),2))`;
}
