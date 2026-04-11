type LogLevel = "INFO" | "WARN" | "ERROR";
const REDACTED_VALUE = "[REDACTED]";
const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|cookie|refresh[_-]?token|access[_-]?token|tunnel|signingkey|encryptionkey)/i;
const SENSITIVE_VALUE_PATTERN = /(bearer\s+\S+|(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+)|(?:^|[?&])(access_token|refresh_token|token|secret)=)/i;

export function sanitizeLogMeta(meta: unknown, parentKey = ""): unknown {
  if (meta === null || meta === undefined) {
    return meta;
  }

  if (Array.isArray(meta)) {
    return meta.map((entry) => sanitizeLogMeta(entry, parentKey));
  }

  if (typeof meta === "object") {
    const sanitizedEntries = Object.entries(meta as Record<string, unknown>).map(([key, value]) => {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        return [key, REDACTED_VALUE];
      }

      return [key, sanitizeLogMeta(value, key)];
    });

    return Object.fromEntries(sanitizedEntries);
  }

  if (typeof meta === "string" && SENSITIVE_KEY_PATTERN.test(parentKey)) {
    return REDACTED_VALUE;
  }

  if (typeof meta === "string" && SENSITIVE_VALUE_PATTERN.test(meta)) {
    return REDACTED_VALUE;
  }

  return meta;
}

function write(level: LogLevel, message: string, meta?: unknown): void {
  const timestamp = new Date().toISOString();
  const payload = meta === undefined ? "" : ` ${JSON.stringify(sanitizeLogMeta(meta))}`;
  const line = `[${timestamp}] [${level}] ${message}${payload}`;

  if (level === "ERROR") {
    console.error(line);
    return;
  }

  if (level === "WARN") {
    console.warn(line);
    return;
  }

  console.log(line);
}

export const logger = {
  info(message: string, meta?: unknown): void {
    write("INFO", message, meta);
  },
  warn(message: string, meta?: unknown): void {
    write("WARN", message, meta);
  },
  error(message: string, meta?: unknown): void {
    write("ERROR", message, meta);
  },
};

export type Logger = typeof logger;
