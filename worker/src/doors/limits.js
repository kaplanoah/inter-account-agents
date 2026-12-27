/**
 * How much one call to a tool may send. The rules allow far less text, and refuse a longer one in
 * words Claude can act on, so this only stops what no Claude would send.
 */
export const MAX_TOOL_CALL_BYTES = 256 * 1024;
