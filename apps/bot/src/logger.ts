type LogLevel = "INFO" | "WARN" | "ERROR";

function write(level: LogLevel, message: string, meta?: unknown): void {
  const timestamp = new Date().toISOString();
  const payload = meta === undefined ? "" : ` ${JSON.stringify(meta)}`;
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

