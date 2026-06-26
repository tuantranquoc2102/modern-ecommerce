// EMVCo QR primitives used by VietQR (NAPAS) dynamic codes.
//   TLV: each field is ID(2) + LENGTH(2) + VALUE.
//   CRC: CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over the whole payload
//        including the "6304" CRC tag+length, rendered as 4 uppercase hex chars.

/** Encode one EMVCo TLV field. Value is ASCII (BINs, amounts, refs). */
export function tlv(id: string, value: string): string {
  const len = value.length.toString().padStart(2, '0');
  if (value.length > 99) throw new Error(`TLV value too long for field ${id}`);
  return `${id}${len}${value}`;
}

export function crc16Ccitt(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Append the CRC field (63) computed over the body + "6304". */
export function withCrc(body: string): string {
  const toSign = `${body}6304`;
  return `${toSign}${crc16Ccitt(toSign)}`;
}

/** Validate a payload's trailing CRC (used by tests / inbound parsing). */
export function isCrcValid(payload: string): boolean {
  if (payload.length < 8) return false;
  const body = payload.slice(0, -4);
  const provided = payload.slice(-4);
  return crc16Ccitt(body) === provided.toUpperCase();
}
