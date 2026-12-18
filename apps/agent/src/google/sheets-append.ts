/** The OAuth scope with which the Sheets API edits the user's Google Sheets files (`appendRows`). */
export const SPREADSHEETS_SCOPE =
	"https://www.googleapis.com/auth/spreadsheets";

/** The `fields` of `spreadsheets.get` read to choose the sheet to add to. */
export const SPREADSHEET_FIELDS =
	"properties.title,sheets.properties(sheetId,title,sheetType,gridProperties.rowCount)";

/** The `fields` of `spreadsheets.get` read, over the sheet's first {@link HEADER_ROWS} rows, to find the header. */
export const HEADER_FIELDS =
	"sheets.data.rowData.values(formattedValue,userEnteredFormat.numberFormat)";

/** How many rows from the top the header is looked for in; a table may have a title or notes above it. */
export const HEADER_ROWS = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
// Sheets counts dates in days from this one.
const SERIAL_EPOCH = Date.UTC(1899, 11, 30);

// A leading zero marks a code or a phone number, and Sheets keeps 15 significant digits: those stay text.
const NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/;
const MAX_DIGITS = 15;
const DATE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;

// The header names, as columnKey() gives them, of a column that holds the link to the thread a row came from.
const THREAD_COLUMNS = new Set([
	"元スレッド",
	"スレッド",
	"スレッドのリンク",
	"スレッドurl",
	"thread",
	"original thread",
	"thread link",
	"thread url",
]);

/** A cell's number format, as the Sheets API has it. */
interface NumberFormat {
	type?: string;
	pattern?: string;
}

/** `spreadsheets.get` with {@link SPREADSHEET_FIELDS}, as far as it is read here. */
export interface SpreadsheetShape {
	properties?: { title?: string };
	sheets?: {
		properties?: {
			sheetId?: number;
			title?: string;
			sheetType?: string;
			gridProperties?: { rowCount?: number };
		};
	}[];
}

/** A row of `spreadsheets.get` with {@link HEADER_FIELDS}. */
export interface HeaderRowShape {
	values?: {
		formattedValue?: string;
		userEnteredFormat?: { numberFormat?: NumberFormat };
	}[];
}

/** A sheet (tab) of cells in a file. */
export interface GridSheet {
	id: number;
	title: string;
	rowCount: number;
}

/** A table's header: the text of each column from A, and the number format of the cell below it. */
export interface TableHeader {
	columns: string[];
	formats: (NumberFormat | undefined)[];
}

/** What {@link findHeader} finds. */
export type HeaderSearch =
	| { kind: "found"; header: TableHeader }
	/** No row has all the columns; `columns` are those of the row that looks like the header, empty without one. */
	| { kind: "missing"; missing: string[]; columns: string[] }
	/** The header has more than one column of the name `column`. */
	| { kind: "duplicate"; column: string };

/** Returns the sheets of `file` that hold cells, in order, leaving out those that are only a chart. */
export function gridSheets(file: SpreadsheetShape): GridSheet[] {
	return (file.sheets ?? []).flatMap(({ properties }) =>
		properties?.sheetId === undefined ||
		properties.title === undefined ||
		(properties.sheetType ?? "GRID") !== "GRID"
			? []
			: [
					{
						id: properties.sheetId,
						title: properties.title,
						rowCount: properties.gridProperties?.rowCount ?? HEADER_ROWS,
					},
				],
	);
}

/**
 * Returns the sheet to add to: the one named `title` (without regard to case, as Sheets compares names), else the
 * one the link was opened at (`gid`), else the only one.
 *
 * @returns `null` when no sheet has that name, or nothing tells which of several is meant.
 */
export function chooseSheet(
	sheets: readonly GridSheet[],
	title: string | null,
	gid: number | null,
): GridSheet | null {
	if (title !== null) {
		const key = title.trim().toLowerCase();
		return sheets.find((sheet) => sheet.title.toLowerCase() === key) ?? null;
	}
	const opened = sheets.find((sheet) => sheet.id === gid);
	return opened ?? (sheets.length === 1 ? sheets[0] : null);
}

/**
 * Finds the header: the first of `rows` that has every one of `names`, compared without regard to case, width and
 * spacing.
 *
 * @param rows The sheet's rows from the top.
 */
export function findHeader(
	rows: readonly HeaderRowShape[],
	names: readonly string[],
): HeaderSearch {
	const texts = rows.map((row) =>
		(row.values ?? []).map((cell) => cell.formattedValue?.trim() ?? ""),
	);
	for (const [index, columns] of texts.slice(0, HEADER_ROWS).entries()) {
		const keys = columns.map(columnKey);
		if (!names.every((name) => keys.includes(columnKey(name)))) {
			continue;
		}
		const duplicate = names.find(
			(name) => keys.filter((key) => key === columnKey(name)).length > 1,
		);
		if (duplicate !== undefined) {
			return { kind: "duplicate", column: duplicate };
		}
		const below = rows[index + 1]?.values ?? [];
		return {
			kind: "found",
			header: {
				columns,
				formats: columns.map(
					(_, column) => below[column]?.userEnteredFormat?.numberFormat,
				),
			},
		};
	}
	const filled = texts.map((row) => row.filter((text) => text !== ""));
	const columns =
		filled.find((row) => row.length > 1) ??
		filled.find((row) => row.length > 0) ??
		[];
	const keys = new Set(columns.map(columnKey));
	return {
		kind: "missing",
		missing: names.filter((name) => !keys.has(columnKey(name))),
		columns,
	};
}

/**
 * Lays `row` out under `header`: the text of each column from A, empty where the row says nothing. A column for the
 * thread's link ({@link THREAD_COLUMNS}) that the row leaves out gets `threadUrl`.
 *
 * @param row The values by column name; every name must be in `header` ({@link findHeader}).
 */
export function layOutRow(
	header: TableHeader,
	row: Readonly<Record<string, string>>,
	threadUrl: string | null,
): string[] {
	const values = new Map(
		Object.entries(row).map(([name, value]) => [columnKey(name), value.trim()]),
	);
	return header.columns.map((column) => {
		const key = columnKey(column);
		return (
			values.get(key) ?? (THREAD_COLUMNS.has(key) ? (threadUrl ?? "") : "")
		);
	});
}

/**
 * Returns the Sheets API `batchUpdate` request that adds `rows` ({@link layOutRow}) after the last row with data of
 * the sheet `sheetId`, growing the sheet when it is full.
 *
 * Plain numbers and `YYYY-MM-DD` (or `/`) dates become numbers and dates, unless the column is formatted as text;
 * everything else is written as text. A value is never read as a formula: it may come from a customer's message, and
 * a formula such as `IMPORTXML` could send the sheet's contents outside. Each cell takes the number format of the
 * first row below the header.
 */
export function appendRowsRequest(
	sheetId: number,
	header: TableHeader,
	rows: readonly (readonly string[])[],
): object {
	return {
		// `values.append` guesses the table's bounds, and so the column it starts from; this always starts from A.
		appendCells: {
			sheetId,
			rows: rows.map((row) => ({
				values: row.map((text, column) => cell(text, header.formats[column])),
			})),
			fields: "userEnteredValue,userEnteredFormat.numberFormat",
		},
	};
}

function cell(text: string, format: NumberFormat | undefined): object {
	const formatted = (numberFormat: NumberFormat | undefined) =>
		numberFormat === undefined ? {} : { userEnteredFormat: { numberFormat } };
	if (text === "") {
		return formatted(format);
	}
	if (format?.type !== "TEXT") {
		const serial = dateSerial(text);
		if (serial !== null) {
			const dated = format?.type === "DATE" || format?.type === "DATE_TIME";
			return {
				userEnteredValue: { numberValue: serial },
				...formatted(dated ? format : { type: "DATE" }),
			};
		}
		if (NUMBER.test(text) && text.replace(/\D/g, "").length <= MAX_DIGITS) {
			return {
				userEnteredValue: { numberValue: Number(text) },
				...formatted(format),
			};
		}
	}
	return { userEnteredValue: { stringValue: text }, ...formatted(format) };
}

function dateSerial(text: string): number | null {
	const match = DATE.exec(text);
	if (match === null) {
		return null;
	}
	const [year, month, day] = match.slice(1).map(Number);
	const time = Date.UTC(year, month - 1, day);
	const date = new Date(time);
	// Date.UTC carries a day that does not exist, such as February 30, over to the next month.
	return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
		? (time - SERIAL_EPOCH) / DAY_MS
		: null;
}

function columnKey(name: string): string {
	return name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}
