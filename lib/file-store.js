"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 单文件最大 10 MiB，防止误选超大文件导致内存溢出
const MAX_BACKUPS = 20;
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/** 计算文本内容的 SHA-256 摘要，用作并发保存冲突检测版本号。 */
const revision = (content) =>
  crypto.createHash("sha256").update(content).digest("hex");

/** 根据任务文件规范化路径计算其专属历史备份子目录。 */
const backupFolder = (filePath, root) => {
  const rawBase = path.basename(filePath, path.extname(filePath));
  const safeBase =
    rawBase.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 64) || "tasks";
  return path.join(
    root,
    `${safeBase}-${revision(path.resolve(filePath)).slice(0, 8)}`,
  );
};

/**
 * 以断电安全的方式写入新文件（独占创建 + fsync 落盘）。
 * 在不支持 fsync 的虚拟/网络文件系统上优雅降级，不中断保存流程。
 */
function writeFileDurable(targetPath, content, mode) {
  const flags =
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
  const fd = fs.openSync(targetPath, flags, mode);
  try {
    fs.writeFileSync(fd, content, "utf8");
    try {
      fs.fsyncSync(fd);
    } catch (syncError) {
      if (
        !["EINVAL", "EBADF", "EROFS", "ENOTSUP", "EPERM"].includes(
          syncError?.code,
        )
      ) {
        throw syncError;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** 同步短暂等待，仅用于 Windows 云盘/杀软瞬时占用锁下的极短退避。 */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* 兼容禁用 SharedArrayBuffer 的受限环境 */
    }
  }
}

/** 原子替换目标文件，在 Windows 瞬时锁（EPERM/EBUSY）时执行有限次退避重试。 */
function renameWithRetry(tempPath, targetPath) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      fs.renameSync(tempPath, targetPath);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt === 3) {
        throw error;
      }
      sleepSync(25 * (attempt + 1));
    }
  }
  throw lastError;
}

/** 读取本地 Markdown 任务文件；文件不存在时不自动创建，返回初始模板与 null 版本号。 */
function read(filePath, seed = "") {
  try {
    if (typeof filePath !== "string" || !filePath.trim()) {
      return { success: false, error: "无效的文件路径", filePath };
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return { success: false, error: "目标路径不是普通文件", filePath };
    }
    if (stat.size > MAX_FILE_BYTES) {
      return {
        success: false,
        error: "文件体积超过 10 MB 限制，已拒绝载入",
        filePath,
      };
    }
    const content = fs.readFileSync(filePath, "utf8");
    return { success: true, content, filePath, revision: revision(content) };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { success: true, content: seed, filePath, revision: null };
    }
    return { success: false, error: error.message, filePath };
  }
}

/**
 * 乐观锁安全保存：校验内容与摘要版本号、滚动保留最近 20 份备份、
 * 写临时文件并二次复验冲突后再执行原子重命名替换。
 */
function save(filePath, request, backupDir) {
  let temp;
  try {
    if (
      !request ||
      typeof request.content !== "string" ||
      Buffer.byteLength(request.content, "utf8") > MAX_FILE_BYTES
    ) {
      throw new Error("无效的文件内容");
    }
    if (request.filePath !== filePath) {
      throw new Error("当前文件已切换，请重新载入");
    }
    const disk = read(filePath);
    if (!disk.success) return disk;
    if (disk.revision !== request.revision) {
      return {
        success: false,
        conflict: true,
        error: "文件已被其他程序修改，请先处理冲突",
      };
    }
    const nextRevision = revision(request.content);
    if (disk.revision === nextRevision) {
      return { success: true, revision: disk.revision };
    }
    if (disk.revision !== null && backupDir) {
      const dir = backupFolder(filePath, backupDir);
      fs.mkdirSync(dir, { recursive: true });
      const backupFile = path.join(
        dir,
        `${Date.now()}-${process.hrtime.bigint().toString().padStart(20, "0")}-${crypto.randomUUID()}.md`,
      );
      writeFileDurable(backupFile, disk.content, 0o600);
      // 清理过期备份采用尽最大努力策略，避免单个旧备份被外部占用导致当前保存失败
      try {
        const old = fs
          .readdirSync(dir)
          .filter((name) => name.endsWith(".md"))
          .sort()
          .reverse()
          .slice(MAX_BACKUPS);
        for (const name of old) {
          try {
            fs.unlinkSync(path.join(dir, name));
          } catch (_) {
            /* 忽略被占用的历史备份，待下次保存时再清理 */
          }
        }
      } catch (_) {
        /* 保留当前保存流程不受历史清理目录读错误影响 */
      }
    }
    temp = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`,
    );
    writeFileDurable(temp, request.content, 0o600);
    // 准备临时文件后二次校验磁盘摘要，捕获备份/写入窗口期的并发外部修改
    const latest = read(filePath);
    if (!latest.success || latest.revision !== disk.revision) {
      return {
        success: false,
        conflict: true,
        error: "文件在保存期间发生变化",
      };
    }
    renameWithRetry(temp, filePath);
    return { success: true, revision: nextRevision };
  } catch (error) {
    return { success: false, error: error.message };
  } finally {
    try {
      if (temp && fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch (_) {
      /* 若临时文件清理被拒绝，保留原始保存错误供调用方展示 */
    }
  }
}

module.exports = {
  read,
  save,
  revision,
  backupFolder,
  MAX_FILE_BYTES,
  MAX_BACKUPS,
};
