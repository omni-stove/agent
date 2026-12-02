import { deflateRawSync } from "node:zlib";

/**
 * Builds a ZIP archive of `files` (path → content) as actions/upload-artifact does: each entry deflated (or
 * stored when `stored`), with its sizes left to a data descriptor after the data and given only in the central
 * directory.
 */
export function zipOf(
	files: Record<string, string>,
	options: { stored?: boolean } = {},
): Uint8Array {
	const parts: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const [name, content] of Object.entries(files)) {
		const nameBytes = Buffer.from(name, "utf8");
		const raw = Buffer.from(content, "utf8");
		const data = options.stored === true ? raw : deflateRawSync(raw);
		const method = options.stored === true ? 0 : 8;
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0008, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt16LE(nameBytes.length, 26);
		const descriptor = Buffer.alloc(16);
		descriptor.writeUInt32LE(0x08074b50, 0);
		descriptor.writeUInt32LE(data.length, 8);
		descriptor.writeUInt32LE(raw.length, 12);
		const entry = Buffer.alloc(46);
		entry.writeUInt32LE(0x02014b50, 0);
		entry.writeUInt16LE(20, 4);
		entry.writeUInt16LE(20, 6);
		entry.writeUInt16LE(0x0008, 8);
		entry.writeUInt16LE(method, 10);
		entry.writeUInt32LE(data.length, 20);
		entry.writeUInt32LE(raw.length, 24);
		entry.writeUInt16LE(nameBytes.length, 28);
		entry.writeUInt32LE(offset, 42);
		central.push(entry, nameBytes);
		parts.push(local, nameBytes, data, descriptor);
		offset += local.length + nameBytes.length + data.length + descriptor.length;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(Object.keys(files).length, 8);
	end.writeUInt16LE(Object.keys(files).length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...parts, directory, end]));
}
