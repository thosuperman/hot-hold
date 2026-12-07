export type LogLevel = "debug" | "info" | "warn" | "error";

const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|api[-_]?key|auth)/i;
const E164_PHONE_PATTERN = /\+\d{7,15}/g;

export function maskPhoneNumber(value: string): string {
  return value.replace(E164_PHONE_PATTERN, (match) => {
    const tail = match.slice(-4);
    return `***${tail}`;
  });
}

export function sanitizeLogValue(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY_PATTERN.test(key)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    return maskPhoneNumber(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeLogValue(v, k);
    }
    return out;
  }
  return value;
}

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export function createLogger(component: string, silent = false): Logger {
  const emit = (level: LogLevel, msg: string, meta?: Record<string, unknown>) => {
    if (silent) return;
    const entry = {
      ts: new Date().toISOString(),
      level,
      component,
      msg: maskPhoneNumber(msg),
      ...(meta ? { meta: sanitizeLogValue(meta) } : {})
    };
    const line = JSON.stringify(entry);
    if (level === "error") {
      console.error(line);
    } else if (level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
  };

  return {
    debug: (msg, meta) => emit("debug", msg, meta),
    info: (msg, meta) => emit("info", msg, meta),
    warn: (msg, meta) => emit("warn", msg, meta),
    error: (msg, meta) => emit("error", msg, meta)
  };
}
