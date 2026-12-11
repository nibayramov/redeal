import { KNOWN_LOCATIONS, LOCATION_TO_ID } from "./location-dict";

export const COMPACT_PARAM = "f";

const CODEC_VERSION_V1 = 1;
const CODEC_VERSION_V2 = 2;
const MAX_MULTI_LOCATIONS = 256;
const MAX_TEXT_BYTES = 1024;
const MAX_RAW_NUMERIC_BYTES = 64;
const LZ_MAX_DIST = 256;
const LZ_MIN_MATCH = 3;
const LZ_MAX_MATCH = 18;

const SORT_VALUES = [
	"disc",
	"drops",
	"new",
	"price-asc",
	"price-desc",
	"area",
	"ppsm",
] as const;

const CATEGORY_VALUES = ["", "new", "old", "house"] as const;
const MORTGAGE_VALUES = ["", "false", "true"] as const;

const BOOLEAN_IDS = [
	"hasRepair",
	"hasDocument",
	"hasMortgage",
	"isUrgent",
	"notLastFloor",
] as const;

const NUMERIC_IDS = [
	"minPrice",
	"maxPrice",
	"minPriceSqm",
	"maxPriceSqm",
	"minArea",
	"maxArea",
	"minRooms",
	"maxRooms",
	"minFloor",
	"maxFloor",
	"minTotalFloors",
	"maxTotalFloors",
] as const;

const SLUG_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789-/";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

class BitWriter {
	private bytes: number[] = [];
	private curByte = 0;
	private bitCount = 0;

	writeBits(value: number, numBits: number): void {
		for (let i = numBits - 1; i >= 0; i--) {
			this.curByte = (this.curByte << 1) | ((value >>> i) & 1);
			this.bitCount++;
			if (this.bitCount === 8) {
				this.bytes.push(this.curByte);
				this.curByte = 0;
				this.bitCount = 0;
			}
		}
	}

	writeByte(byte: number): void {
		this.writeBits(byte & 0xff, 8);
	}

	writeBytes(bytes: Uint8Array): void {
		for (let i = 0; i < bytes.length; i++) {
			this.writeByte(bytes[i] ?? 0);
		}
	}

	writeVarint(value: number): void {
		let v = value;
		while (v >= 128) {
			this.writeByte((v % 128) | 0x80);
			v = Math.floor(v / 128);
		}
		this.writeByte(v);
	}

	finish(): Uint8Array {
		if (this.bitCount > 0) {
			this.bytes.push(this.curByte << (8 - this.bitCount));
			this.curByte = 0;
			this.bitCount = 0;
		}
		return new Uint8Array(this.bytes);
	}
}

class BitReader {
	private byteIdx = 0;
	private bitIdx = 0;

	constructor(private readonly bytes: Uint8Array) {}

	remainingBits(): number {
		return (this.bytes.length - this.byteIdx) * 8 - this.bitIdx;
	}

	readBits(numBits: number): number | null {
		if (this.remainingBits() < numBits) return null;
		let value = 0;
		for (let i = 0; i < numBits; i++) {
			const byte = this.bytes[this.byteIdx] ?? 0;
			const bit = (byte >>> (7 - this.bitIdx)) & 1;
			value = (value << 1) | bit;
			this.bitIdx++;
			if (this.bitIdx === 8) {
				this.bitIdx = 0;
				this.byteIdx++;
			}
		}
		return value;
	}

	readByte(): number | null {
		return this.readBits(8);
	}

	readBytes(length: number): Uint8Array | null {
		if (this.remainingBits() < length * 8) return null;
		const out = new Uint8Array(length);
		for (let i = 0; i < length; i++) {
			const b = this.readByte();
			if (b === null) return null;
			out[i] = b;
		}
		return out;
	}

	readVarint(maxBytes = 8): number | null {
		let result = 0;
		let mult = 1;
		for (let i = 0; i < maxBytes; i++) {
			const b = this.readByte();
			if (b === null) return null;
			result += (b & 0x7f) * mult;
			if (!Number.isSafeInteger(result)) return null;
			if ((b & 0x80) === 0) return result;
			mult *= 128;
		}
		return null;
	}

	verifyEnd(): boolean {
		const rem = this.remainingBits();
		if (rem < 0 || rem >= 8) return false;
		if (rem === 0) return true;
		return this.readBits(rem) === 0;
	}
}

type LzToken =
	| { type: "lit"; idx: number }
	| { type: "ref"; dist: number; len: number };

function compressSlugLz(
	bodyIndices: number[],
	history: number[],
): { tokens: LzToken[]; totalBits: number } {
	const tokens: LzToken[] = [];
	const work = history.slice();
	let totalBits = 0;
	let i = 0;

	while (i < bodyIndices.length) {
		const maxLen = Math.min(LZ_MAX_MATCH, bodyIndices.length - i);
		let bestLen = 0;
		let bestDist = 0;

		if (maxLen >= LZ_MIN_MATCH && work.length > 0) {
			const minPos = Math.max(0, work.length - LZ_MAX_DIST);
			for (let pos = work.length - 1; pos >= minPos; pos--) {
				let matchLen = 0;
				while (matchLen < maxLen) {
					const srcIdx = pos + matchLen;
					const srcVal =
						srcIdx < work.length
							? work[srcIdx]
							: bodyIndices[i + (srcIdx - work.length)];
					if (srcVal !== bodyIndices[i + matchLen]) break;
					matchLen++;
				}
				if (matchLen >= LZ_MIN_MATCH && matchLen > bestLen) {
					bestLen = matchLen;
					bestDist = work.length - pos;
					if (bestLen === maxLen) break;
				}
			}
		}

		if (bestLen >= LZ_MIN_MATCH) {
			tokens.push({ type: "ref", dist: bestDist, len: bestLen });
			totalBits += 13; // 1 flag + 8 dist + 4 len
			for (let k = 0; k < bestLen; k++) {
				work.push(bodyIndices[i + k] ?? 0);
			}
			i += bestLen;
		} else {
			const idx = bodyIndices[i] ?? 0;
			tokens.push({ type: "lit", idx });
			totalBits += 7; // 1 flag + 6 char
			work.push(idx);
			i++;
		}
	}

	return { tokens, totalBits };
}

function toBase64Url(bytes: Uint8Array): string {
	let bin = "";
	for (let i = 0; i < bytes.length; i++) {
		bin += String.fromCharCode(bytes[i] ?? 0);
	}
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): Uint8Array | null {
	if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
	const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
	const padLen = (4 - (b64.length % 4)) % 4;
	const padded = b64 + "=".repeat(padLen);
	let bin: string;
	try {
		bin = atob(padded);
	} catch {
		return null;
	}
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) {
		bytes[i] = bin.charCodeAt(i);
	}
	return bytes;
}

function trySplitSlug(loc: string): {
	hasBakiPrefix: boolean;
	hasMetroSuffix: boolean;
	bodyIndices: number[];
} | null {
	let body = loc;
	let hasBakiPrefix = false;
	let hasMetroSuffix = false;

	if (body.startsWith("baki/")) {
		hasBakiPrefix = true;
		body = body.slice(5);
	}
	if (body.endsWith("-metrosu")) {
		hasMetroSuffix = true;
		body = body.slice(0, -8);
	}

	if (body.length > 63) return null;

	const bodyIndices: number[] = [];
	for (let i = 0; i < body.length; i++) {
		const ch = body[i] ?? "";
		const idx = SLUG_ALPHABET.indexOf(ch);
		if (idx === -1) return null;
		bodyIndices.push(idx);
	}

	return { hasBakiPrefix, hasMetroSuffix, bodyIndices };
}

function isNonNegativeNumericString(raw: string): boolean {
	if (!raw || raw === "undefined" || raw === "null") return false;
	if (!/^\d+(\.\d+)?$/.test(raw)) return false;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0;
}

/**
 * Encodes search filter parameters into a compact URL-safe Base64url token (v2).
 * Returns `""` when all filter parameters are at their default values.
 */
export function encodeFilterParams(params: URLSearchParams): string {
	const rawLocation = params.get("location") ?? "";
	const locations = rawLocation
		.split(",")
		.map((s) => s.trim())
		.filter((s) => s.length > 0 && s !== "__all__");
	const hasLocations = locations.length > 0;

	const thresholdRaw = params.get("threshold")?.trim() ?? "";
	let threshold = 10;
	if (thresholdRaw !== "" && /^\d+$/.test(thresholdRaw)) {
		threshold = Math.min(100, Math.max(0, Number(thresholdRaw)));
	}
	const hasThreshold = threshold !== 10;

	const sortVal = params.get("sort") ?? "disc";
	const sortIdxRaw = SORT_VALUES.indexOf(
		sortVal as (typeof SORT_VALUES)[number],
	);
	const sortIdx = sortIdxRaw >= 0 ? sortIdxRaw : 0;

	const isRent = params.get("listingType") === "rent" ? 1 : 0;

	const catVal = params.get("category") ?? "";
	const catIdxRaw = CATEGORY_VALUES.indexOf(
		catVal as (typeof CATEGORY_VALUES)[number],
	);
	const catIdx = catIdxRaw >= 0 ? catIdxRaw : 0;

	const mortVal = params.get("hasActiveMortgage") ?? "";
	const mortIdxRaw = MORTGAGE_VALUES.indexOf(
		mortVal as (typeof MORTGAGE_VALUES)[number],
	);
	const mortIdx = mortIdxRaw >= 0 ? mortIdxRaw : 0;

	const hasEnums =
		sortIdx !== 0 || isRent !== 0 || catIdx !== 0 || mortIdx !== 0;

	let boolMask = 0;
	for (let i = 0; i < BOOLEAN_IDS.length; i++) {
		const id = BOOLEAN_IDS[i];
		if (id && params.get(id) === "true") {
			boolMask |= 1 << (BOOLEAN_IDS.length - 1 - i);
		}
	}
	const hasBooleans = boolMask !== 0;

	let numericMask = 0;
	const numericValues: string[] = [];
	for (let i = 0; i < NUMERIC_IDS.length; i++) {
		const id = NUMERIC_IDS[i];
		const raw = id ? (params.get(id)?.trim() ?? "") : "";
		if (isNonNegativeNumericString(raw)) {
			numericMask |= 1 << (NUMERIC_IDS.length - 1 - i);
			numericValues.push(raw);
		}
	}
	const hasNumerics = numericMask !== 0;

	const descRaw = params.get("descriptionSearch")?.trim() ?? "";
	const desc = descRaw !== "undefined" && descRaw !== "null" ? descRaw : "";
	const hasDesc = desc.length > 0;

	const sectionMask =
		(hasLocations ? 0x20 : 0) |
		(hasThreshold ? 0x10 : 0) |
		(hasEnums ? 0x08 : 0) |
		(hasBooleans ? 0x04 : 0) |
		(hasNumerics ? 0x02 : 0) |
		(hasDesc ? 0x01 : 0);

	if (sectionMask === 0) return "";

	const writer = new BitWriter();
	writer.writeBits(CODEC_VERSION_V2, 3);
	writer.writeBits(sectionMask, 6);

	if (hasLocations) {
		if (locations.length === 1) {
			writer.writeBits(0, 1);
		} else {
			writer.writeBits(1, 1);
			writer.writeVarint(locations.length - 2);
		}

		const slugHistory: number[] = [];

		for (const loc of locations) {
			const dictId = LOCATION_TO_ID.get(loc);
			if (dictId !== undefined) {
				writer.writeBits(0, 1);
				writer.writeVarint(dictId);
				const split = trySplitSlug(loc);
				if (split) {
					for (const idx of split.bodyIndices) {
						slugHistory.push(idx);
					}
				}
				continue;
			}

			writer.writeBits(1, 1);
			const slug = trySplitSlug(loc);
			if (slug) {
				writer.writeBits(0, 1);
				writer.writeBits(slug.hasBakiPrefix ? 1 : 0, 1);
				writer.writeBits(slug.hasMetroSuffix ? 1 : 0, 1);
				writer.writeBits(slug.bodyIndices.length, 6);

				const plainBits = slug.bodyIndices.length * 6;
				const lz = compressSlugLz(slug.bodyIndices, slugHistory);
				if (lz.totalBits < plainBits) {
					writer.writeBits(1, 1);
					for (const tok of lz.tokens) {
						if (tok.type === "lit") {
							writer.writeBits(0, 1);
							writer.writeBits(tok.idx, 6);
						} else {
							writer.writeBits(1, 1);
							writer.writeBits(tok.dist - 1, 8);
							writer.writeBits(tok.len - LZ_MIN_MATCH, 4);
						}
					}
				} else {
					writer.writeBits(0, 1);
					for (const idx of slug.bodyIndices) {
						writer.writeBits(idx, 6);
					}
				}

				for (const idx of slug.bodyIndices) {
					slugHistory.push(idx);
				}
			} else {
				const bytes = textEncoder.encode(loc);
				writer.writeBits(1, 1);
				writer.writeVarint(bytes.length);
				writer.writeBytes(bytes);
			}
		}
	}

	if (hasThreshold) {
		writer.writeBits(threshold, 7);
	}

	if (hasEnums) {
		writer.writeBits(sortIdx, 3);
		writer.writeBits(isRent, 1);
		writer.writeBits(catIdx, 2);
		writer.writeBits(mortIdx, 2);
	}

	if (hasBooleans) {
		writer.writeBits(boolMask, BOOLEAN_IDS.length);
	}

	if (hasNumerics) {
		writer.writeBits(numericMask, NUMERIC_IDS.length);
		for (const raw of numericValues) {
			if (/^\d+$/.test(raw)) {
				const n = Number(raw);
				if (Number.isSafeInteger(n)) {
					if (n >= 1000 && n % 1000 === 0) {
						writer.writeBits(1, 2);
						writer.writeVarint(n / 1000);
					} else {
						writer.writeBits(0, 2);
						writer.writeVarint(n);
					}
					continue;
				}
			}

			if (/^\d+\.\d$/.test(raw)) {
				const scaled = Math.round(Number(raw) * 10);
				if (Number.isSafeInteger(scaled)) {
					writer.writeBits(2, 2);
					writer.writeVarint(scaled);
					continue;
				}
			}

			const bytes = textEncoder.encode(raw);
			writer.writeBits(3, 2);
			writer.writeVarint(bytes.length);
			writer.writeBytes(bytes);
		}
	}

	if (hasDesc) {
		const bytes = textEncoder.encode(desc);
		writer.writeVarint(bytes.length);
		writer.writeBytes(bytes);
	}

	return toBase64Url(writer.finish());
}

function decodeLocationsV1(reader: BitReader, count: number): string[] | null {
	const locations: string[] = [];
	for (let i = 0; i < count; i++) {
		const isRaw = reader.readBits(1);
		if (isRaw === null) return null;

		if (isRaw === 0) {
			const hasBakiPrefix = reader.readBits(1);
			const hasMetroSuffix = reader.readBits(1);
			const len = reader.readBits(6);
			if (hasBakiPrefix === null || hasMetroSuffix === null || len === null) {
				return null;
			}
			let body = "";
			for (let j = 0; j < len; j++) {
				const idx = reader.readBits(6);
				if (idx === null || idx >= SLUG_ALPHABET.length) return null;
				body += SLUG_ALPHABET[idx] ?? "";
			}
			locations.push(
				`${hasBakiPrefix ? "baki/" : ""}${body}${hasMetroSuffix ? "-metrosu" : ""}`,
			);
		} else {
			const byteLen = reader.readVarint();
			if (byteLen === null || byteLen === 0 || byteLen > MAX_TEXT_BYTES) {
				return null;
			}
			const buf = reader.readBytes(byteLen);
			if (!buf) return null;
			try {
				locations.push(textDecoder.decode(buf));
			} catch {
				return null;
			}
		}
	}
	return locations;
}

function decodeLocationsV2(reader: BitReader, count: number): string[] | null {
	const locations: string[] = [];
	const slugHistory: number[] = [];

	for (let i = 0; i < count; i++) {
		const isFallback = reader.readBits(1);
		if (isFallback === null) return null;

		if (isFallback === 0) {
			const dictId = reader.readVarint();
			if (dictId === null || dictId >= KNOWN_LOCATIONS.length) return null;
			const loc = KNOWN_LOCATIONS[dictId];
			if (loc === undefined) return null;
			locations.push(loc);
			const split = trySplitSlug(loc);
			if (split) {
				for (const idx of split.bodyIndices) {
					slugHistory.push(idx);
				}
			}
			continue;
		}

		const isRaw = reader.readBits(1);
		if (isRaw === null) return null;

		if (isRaw === 0) {
			const hasBakiPrefix = reader.readBits(1);
			const hasMetroSuffix = reader.readBits(1);
			const len = reader.readBits(6);
			const isLz = reader.readBits(1);
			if (
				hasBakiPrefix === null ||
				hasMetroSuffix === null ||
				len === null ||
				isLz === null
			) {
				return null;
			}

			let body = "";
			if (isLz === 0) {
				for (let j = 0; j < len; j++) {
					const idx = reader.readBits(6);
					if (idx === null || idx >= SLUG_ALPHABET.length) return null;
					body += SLUG_ALPHABET[idx] ?? "";
					slugHistory.push(idx);
				}
			} else {
				let decoded = 0;
				while (decoded < len) {
					const isRef = reader.readBits(1);
					if (isRef === null) return null;
					if (isRef === 0) {
						const idx = reader.readBits(6);
						if (idx === null || idx >= SLUG_ALPHABET.length) return null;
						body += SLUG_ALPHABET[idx] ?? "";
						slugHistory.push(idx);
						decoded++;
					} else {
						const distMinus1 = reader.readBits(8);
						const lenMinus3 = reader.readBits(4);
						if (distMinus1 === null || lenMinus3 === null) return null;
						const dist = distMinus1 + 1;
						const matchLen = lenMinus3 + LZ_MIN_MATCH;
						if (dist > slugHistory.length || decoded + matchLen > len) {
							return null;
						}
						for (let k = 0; k < matchLen; k++) {
							const idx = slugHistory[slugHistory.length - dist];
							if (idx === undefined || idx >= SLUG_ALPHABET.length) return null;
							body += SLUG_ALPHABET[idx] ?? "";
							slugHistory.push(idx);
						}
						decoded += matchLen;
					}
				}
			}

			locations.push(
				`${hasBakiPrefix ? "baki/" : ""}${body}${hasMetroSuffix ? "-metrosu" : ""}`,
			);
		} else {
			const byteLen = reader.readVarint();
			if (byteLen === null || byteLen === 0 || byteLen > MAX_TEXT_BYTES) {
				return null;
			}
			const buf = reader.readBytes(byteLen);
			if (!buf) return null;
			try {
				locations.push(textDecoder.decode(buf));
			} catch {
				return null;
			}
		}
	}

	return locations;
}

/**
 * Decodes a compact Base64url token (v1 or v2) back into canonical `URLSearchParams`,
 * or returns `null` if the token is malformed or unsupported.
 */
export function decodeCompactToken(token: string): URLSearchParams | null {
	const bytes = fromBase64Url(token);
	if (!bytes || bytes.length === 0) return null;

	const reader = new BitReader(bytes);
	const version = reader.readBits(3);
	if (version !== CODEC_VERSION_V1 && version !== CODEC_VERSION_V2) return null;

	const sectionMask = reader.readBits(6);
	if (sectionMask === null || sectionMask === 0) return null;

	const hasLocations = (sectionMask & 0x20) !== 0;
	const hasThreshold = (sectionMask & 0x10) !== 0;
	const hasEnums = (sectionMask & 0x08) !== 0;
	const hasBooleans = (sectionMask & 0x04) !== 0;
	const hasNumerics = (sectionMask & 0x02) !== 0;
	const hasDesc = (sectionMask & 0x01) !== 0;

	let locations: string[] = [];
	if (hasLocations) {
		const isMulti = reader.readBits(1);
		if (isMulti === null) return null;
		let count = 1;
		if (isMulti === 1) {
			const extra = reader.readVarint();
			if (extra === null) return null;
			count = extra + 2;
		}
		if (count > MAX_MULTI_LOCATIONS) return null;

		const decoded =
			version === CODEC_VERSION_V1
				? decodeLocationsV1(reader, count)
				: decodeLocationsV2(reader, count);
		if (!decoded) return null;
		locations = decoded;
	}

	let threshold = 10;
	if (hasThreshold) {
		const t = reader.readBits(7);
		if (t === null || t > 100) return null;
		threshold = t;
	}

	let sort: (typeof SORT_VALUES)[number] = "disc";
	let listingType: "sale" | "rent" = "sale";
	let category: (typeof CATEGORY_VALUES)[number] = "";
	let hasActiveMortgage: (typeof MORTGAGE_VALUES)[number] = "";

	if (hasEnums) {
		const sortIdx = reader.readBits(3);
		const isRent = reader.readBits(1);
		const catIdx = reader.readBits(2);
		const mortIdx = reader.readBits(2);
		if (
			sortIdx === null ||
			sortIdx >= SORT_VALUES.length ||
			isRent === null ||
			catIdx === null ||
			catIdx >= CATEGORY_VALUES.length ||
			mortIdx === null ||
			mortIdx >= MORTGAGE_VALUES.length
		) {
			return null;
		}
		sort = SORT_VALUES[sortIdx] ?? "disc";
		listingType = isRent === 1 ? "rent" : "sale";
		category = CATEGORY_VALUES[catIdx] ?? "";
		hasActiveMortgage = MORTGAGE_VALUES[mortIdx] ?? "";
	}

	const activeBooleans: string[] = [];
	if (hasBooleans) {
		const boolMask = reader.readBits(BOOLEAN_IDS.length);
		if (boolMask === null || boolMask === 0) return null;
		for (let i = 0; i < BOOLEAN_IDS.length; i++) {
			const id = BOOLEAN_IDS[i];
			if (id && (boolMask & (1 << (BOOLEAN_IDS.length - 1 - i))) !== 0) {
				activeBooleans.push(id);
			}
		}
	}

	const activeNumerics: Array<[string, string]> = [];
	if (hasNumerics) {
		const numericMask = reader.readBits(NUMERIC_IDS.length);
		if (numericMask === null || numericMask === 0) return null;

		for (let i = 0; i < NUMERIC_IDS.length; i++) {
			const id = NUMERIC_IDS[i];
			if (!id || (numericMask & (1 << (NUMERIC_IDS.length - 1 - i))) === 0) {
				continue;
			}
			const scale = reader.readBits(2);
			if (scale === null) return null;

			if (scale === 0) {
				const val = reader.readVarint();
				if (val === null) return null;
				activeNumerics.push([id, String(val)]);
			} else if (scale === 1) {
				const val = reader.readVarint();
				if (val === null) return null;
				const full = val * 1000;
				if (!Number.isSafeInteger(full)) return null;
				activeNumerics.push([id, String(full)]);
			} else if (scale === 2) {
				const val = reader.readVarint();
				if (val === null) return null;
				activeNumerics.push([id, String(val / 10)]);
			} else {
				const byteLen = reader.readVarint();
				if (
					byteLen === null ||
					byteLen === 0 ||
					byteLen > MAX_RAW_NUMERIC_BYTES
				) {
					return null;
				}
				const buf = reader.readBytes(byteLen);
				if (!buf) return null;
				try {
					const raw = textDecoder.decode(buf);
					if (!isNonNegativeNumericString(raw)) return null;
					activeNumerics.push([id, raw]);
				} catch {
					return null;
				}
			}
		}
	}

	let description = "";
	if (hasDesc) {
		const byteLen = reader.readVarint();
		if (byteLen === null || byteLen === 0 || byteLen > MAX_TEXT_BYTES) {
			return null;
		}
		const buf = reader.readBytes(byteLen);
		if (!buf) return null;
		try {
			description = textDecoder.decode(buf);
		} catch {
			return null;
		}
	}

	if (!reader.verifyEnd()) return null;

	const out = new URLSearchParams();
	out.set("location", locations.length > 0 ? locations.join(",") : "__all__");
	out.set("threshold", String(threshold));
	out.set("sort", sort);
	out.set("listingType", listingType);
	if (category) out.set("category", category);
	if (hasActiveMortgage) out.set("hasActiveMortgage", hasActiveMortgage);
	for (const id of activeBooleans) {
		out.set(id, "true");
	}
	for (const [id, val] of activeNumerics) {
		out.set(id, val);
	}
	if (description) out.set("descriptionSearch", description);
	return out;
}

/**
 * Reads `window.location.search` and expands compact `?f=...` tokens when present,
 * falling back to raw query parameters for legacy URLs.
 */
export function readUrlSearchParams(search: string): URLSearchParams {
	const raw = new URLSearchParams(search);
	const token = raw.get(COMPACT_PARAM);
	if (token !== null) {
		return decodeCompactToken(token) ?? new URLSearchParams();
	}
	return raw;
}
