const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;
// A ZIP64 archive puts this in the 32-bit fields and the real values elsewhere.
const ZIP64_MARKER = 0xffffffff;

/**
 * Reads the file `name` out of a ZIP archive, such as a GitHub Actions artifact as its download endpoint serves it.
 *
 * Only what actions/upload-artifact writes is read: entries stored or deflated, found through the central
 * directory (the local headers may leave the sizes to a data descriptor), and no ZIP64.
 *
 * @param zip The whole archive.
 * @param name The entry's path in the archive, e.g. `usage.json`.
 * @returns The entry's bytes, or `null` when the archive has no entry of that name.
 * @throws If the bytes are not such an archive, or the entry uses another compression method.
 */
export async function readZipEntry(
	zip: Uint8Array,
	name: string,
): Promise<Uint8Array | null> {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	const end = findEndOfCentralDirectory(view);
	const count = view.getUint16(end + 10, true);
	let offset = view.getUint32(end + 16, true);
	for (let index = 0; index < count; index += 1) {
		if (
			offset + 46 > view.byteLength ||
			view.getUint32(offset, true) !== CENTRAL_DIRECTORY_ENTRY
		) {
			throw new Error("the ZIP central directory is broken");
		}
		const method = view.getUint16(offset + 10, true);
		const compressedSize = view.getUint32(offset + 20, true);
		const nameLength = view.getUint16(offset + 28, true);
		const extraLength = view.getUint16(offset + 30, true);
		const commentLength = view.getUint16(offset + 32, true);
		const localOffset = view.getUint32(offset + 42, true);
		const entryName = new TextDecoder().decode(
			zip.subarray(offset + 46, offset + 46 + nameLength),
		);
		offset += 46 + nameLength + extraLength + commentLength;
		if (entryName !== name) {
			continue;
		}
		if (compressedSize === ZIP64_MARKER || localOffset === ZIP64_MARKER) {
			throw new Error(`ZIP64 entry ${name} is not supported`);
		}
		if (
			localOffset + 30 > view.byteLength ||
			view.getUint32(localOffset, true) !== LOCAL_FILE_HEADER
		) {
			throw new Error(`the ZIP local header of ${name} is broken`);
		}
		const dataStart =
			localOffset +
			30 +
			view.getUint16(localOffset + 26, true) +
			view.getUint16(localOffset + 28, true);
		if (dataStart + compressedSize > view.byteLength) {
			throw new Error(`the ZIP entry ${name} is truncated`);
		}
		const data = zip.subarray(dataStart, dataStart + compressedSize);
		if (method === STORED) {
			return data;
		}
		if (method === DEFLATED) {
			return inflateRaw(data);
		}
		throw new Error(
			`the ZIP entry ${name} uses compression method ${method}, which is not supported`,
		);
	}
	return null;
}

function findEndOfCentralDirectory(view: DataView): number {
	// The record is 22 bytes followed by a comment of up to 65535 bytes, so it is searched for from the end.
	const last = view.byteLength - 22;
	for (let offset = last; offset >= 0 && offset >= last - 0xffff; offset -= 1) {
		if (view.getUint32(offset, true) === END_OF_CENTRAL_DIRECTORY) {
			return offset;
		}
	}
	throw new Error("not a ZIP archive: no end of central directory");
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([data])
		.stream()
		.pipeThrough(new DecompressionStream("deflate-raw"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}
