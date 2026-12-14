//! **本地笔记**：没有需求工作区时的文档落点（排查 BUG、需求调研…）。
//!
//! # 为什么单独放
//!
//! 文档库（文档库）里的每一份文档都挂在某个需求分支下（`workspaces/<族>/<分支>/`）。
//! 但排查一个线上问题、做一次需求调研，**本来就没有需求、没有分支、没有工作区**，
//! 文档就没地方写、也没地方看（实测反馈）。
//!
//! 所以单独给一个本地目录：`<hub>/notes/`。它就是**普通文件夹**：
//!
//! - 不建分支/工作区，随手就能建文件夹、放文件；
//! - 不进 git，不污染文档库的 `git status`，也不参与「同步到线上」；
//! - 「文档」页的「本地笔记」模式按资源管理器方式管理（建/改名/删）。
//!
//! [[Hub::write_claude_md]] 会把它的路径与用途写进 hub 根 `AGENTS.md`：
//! **没有绑定任何需求时，AI 生成的文档默认写到这里。**
//! 要共享/长期保留时，把文件拷进某期需求的文档目录即可 —— 不做自动「转正」，
//! 因为那一步一定会遇到"转去哪个分支"的问题，猜错比不动更难收拾。

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{Error, Result};
use crate::hub::Hub;

/// `<hub>/notes/`：所有本地笔记的父目录。
pub fn root(hub: &Hub) -> PathBuf {
    hub.root().join("notes")
}

// ── 文件夹式管理（新建 / 重命名 / 删除） ─────────────────────────────
//
// 本地笔记在界面上就是**普通文件夹**：能建文件夹/文件、改名、删除。
// 所有操作都先校验「父目录确实在 notes 根里」（canonicalize 解掉 `..` 与符号链接），
// 删除后再检查目标是否真的消失 —— 旧版 `rm -rf` 不检查就报成功，是本仓库明确要避开的坑。

/// `<hub>/notes` 的绝对路径（不存在就建出来，返回给界面当树根）。
pub fn ensure_root(hub: &Hub) -> Result<String> {
    let dir = root(hub);
    std::fs::create_dir_all(&dir).map_err(|e| Error::io(dir.clone(), e))?;
    Ok(dir.to_string_lossy().to_string())
}

/// 把「父目录 + 末级名字」解析成一个**在 notes 根内**的绝对路径。
///
/// 只看父目录：末级可能是符号链接，重命名/删除要操作链接本身而不是它指向的目标。
fn resolve_new(root: &Path, parent: &str, name: &str) -> Result<PathBuf> {
    std::fs::create_dir_all(root).map_err(|e| Error::io(root, e))?;
    let canon_root = root.canonicalize().map_err(|e| Error::io(root, e))?;
    let canon_parent = Path::new(parent)
        .canonicalize()
        .map_err(|e| Error::io(parent, e))?;
    if !canon_parent.starts_with(&canon_root) {
        return Err(Error::Other(format!("路径不在本地笔记目录内: {parent}")));
    }
    let name = sanitize_entry(name)?;
    Ok(canon_parent.join(name))
}

/// 把**已存在的**笔记路径解析安全：父目录在 notes 根内、末级非空。
fn resolve_existing(root: &Path, path: &str) -> Result<PathBuf> {
    let p = Path::new(path);
    let parent = p
        .parent()
        .ok_or_else(|| Error::Other(format!("路径不合法: {path}")))?;
    let name = p
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .ok_or_else(|| Error::Other(format!("路径不合法: {path}")))?;
    resolve_new(root, &parent.to_string_lossy(), name)
}

/// 文件/文件夹名清洗：跟笔记标题一样去掉路径分隔符与 Windows 非法字符，
/// 但**保留扩展名里的点**；`.`、`..`、以 `.` 开头的（隐藏）一律拒绝。
fn sanitize_entry(name: &str) -> Result<String> {
    let mut out = String::with_capacity(name.len());
    for c in name.trim().chars() {
        if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            out.push('-');
        } else {
            out.push(c);
        }
    }
    let out = out.trim().to_string();
    if out.is_empty() || out == "." || out == ".." || out.starts_with('.') {
        return Err(Error::Other(format!("名称不合法: '{name}'")));
    }
    Ok(out)
}

/// 在 `parent` 下建文件夹，返回新目录的绝对路径。
pub fn mkdir(hub: &Hub, parent: &str, name: &str) -> Result<String> {
    let dst = resolve_new(&root(hub), parent, name)?;
    if dst.exists() {
        return Err(Error::Other(format!("已存在: {}", dst.to_string_lossy())));
    }
    std::fs::create_dir(&dst).map_err(|e| Error::io(dst.clone(), e))?;
    Ok(dst.to_string_lossy().to_string())
}

/// 在 `parent` 下建一个文件，返回绝对路径。
///
/// **必须带后缀**（实测反馈：自动补 `.md` 会让人忘记写后缀，建出意料之外的文件）。
pub fn create_file(hub: &Hub, parent: &str, name: &str) -> Result<String> {
    let dst = resolve_new(&root(hub), parent, name)?;
    if dst
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.is_empty())
        .unwrap_or(true)
    {
        return Err(Error::Other(format!(
            "文件名需要带后缀（如 .md）: '{}'",
            name.trim()
        )));
    }
    if dst.exists() {
        return Err(Error::Other(format!("已存在: {}", dst.to_string_lossy())));
    }
    std::fs::write(&dst, "").map_err(|e| Error::io(dst.clone(), e))?;
    Ok(dst.to_string_lossy().to_string())
}

/// 重命名（文件保留扩展名；界面上不用手敲 `.md`），返回新路径。
pub fn rename(hub: &Hub, path: &str, new_name: &str) -> Result<String> {
    let src = resolve_existing(&root(hub), path)?;
    if !src.exists() {
        return Err(Error::Other(format!("不存在: {path}")));
    }
    let mut name = sanitize_entry(new_name)?;
    if src.is_file() && Path::new(&name).extension().is_none() {
        if let Some(ext) = src.extension().and_then(|s| s.to_str()) {
            name = format!("{name}.{ext}");
        }
    }
    let dst = src
        .parent()
        .map(|p| p.join(&name))
        .ok_or_else(|| Error::Other(format!("路径不合法: {path}")))?;
    if dst.exists() && dst != src {
        return Err(Error::Other(format!("已存在: {}", dst.to_string_lossy())));
    }
    if dst == src {
        return Ok(src.to_string_lossy().to_string());
    }
    std::fs::rename(&src, &dst).map_err(|e| Error::io(src.clone(), e))?;
    Ok(dst.to_string_lossy().to_string())
}

/// 删除文件/文件夹（递归），**删完校验确实没了**。
pub fn delete(hub: &Hub, path: &str) -> Result<()> {
    let target = resolve_existing(&root(hub), path)?;
    if !target.exists() {
        return Err(Error::Other(format!("不存在: {path}")));
    }
    remove_tree(&target)?;
    if target.exists() {
        return Err(Error::RemoveFailed(target));
    }
    Ok(())
}

/// 递归删除：**不跟随符号链接**（链接本身删掉，不碰它指向的东西）。
fn remove_tree(p: &Path) -> Result<()> {
    let md = std::fs::symlink_metadata(p).map_err(|e| Error::io(p, e))?;
    if md.file_type().is_symlink() || !md.is_dir() {
        std::fs::remove_file(p).map_err(|e| Error::io(p, e))
    } else {
        for e in std::fs::read_dir(p).map_err(|e| Error::io(p, e))? {
            let e = e.map_err(|e| Error::io(p, e))?;
            remove_tree(&e.path())?;
        }
        std::fs::remove_dir(p).map_err(|e| Error::io(p, e))
    }
}

/// 移动结果：旧路径 → 新路径（界面据此改已打开标签的路径）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MovedPath {
    pub from: String,
    pub to: String,
}

/// 把若干文件/文件夹**移动**到 `target` 文件夹里（拖拽用）。
///
/// 先把整批校验完再动手：目标已存在、移进自己子目录、路径越界都会在**任何
/// 文件被移动之前**报错。已经在该文件夹里的项直接跳过（不报错）。
pub fn move_into(hub: &Hub, paths: &[String], target: &str) -> Result<Vec<MovedPath>> {
    let root = root(hub);
    std::fs::create_dir_all(&root).map_err(|e| Error::io(root.clone(), e))?;
    let canon_root = root.canonicalize().map_err(|e| Error::io(root.clone(), e))?;
    let dst_dir = Path::new(target)
        .canonicalize()
        .map_err(|e| Error::io(target, e))?;
    if !dst_dir.starts_with(&canon_root) || !dst_dir.is_dir() {
        return Err(Error::Other(format!("目标不在本地笔记目录内: {target}")));
    }

    let mut plan: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut taken: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    for p in paths {
        let src = resolve_existing(&root, p)?;
        if !src.exists() {
            return Err(Error::Other(format!("不存在: {p}")));
        }
        let name = src
            .file_name()
            .map(PathBuf::from)
            .ok_or_else(|| Error::Other(format!("路径不合法: {p}")))?;
        if src.parent() == Some(dst_dir.as_path()) {
            continue; // 已经在目标文件夹里
        }
        // 不能把文件夹拖进它自己/自己的子目录
        if dst_dir.starts_with(&src) || dst_dir == src {
            return Err(Error::Other(format!("不能移动到自身或子目录: {p}")));
        }
        let dst = dst_dir.join(&name);
        if dst.exists() || !taken.insert(dst.clone()) {
            return Err(Error::Other(format!("目标已存在: {}", dst.to_string_lossy())));
        }
        plan.push((src, dst));
    }

    let mut out = Vec::with_capacity(plan.len());
    for (src, dst) in plan {
        std::fs::rename(&src, &dst).map_err(|e| Error::io(src.clone(), e))?;
        out.push(MovedPath {
            from: src.to_string_lossy().to_string(),
            to: dst.to_string_lossy().to_string(),
        });
    }
    Ok(out)
}

// ── 回收站 / 复制 / 从外部导入 ──────────────────────────────────────

/// 删除 = **移到系统回收站**（实测反馈：以为的回收站就是 Finder 的回收站）。
///
/// - macOS：移到 `~/.Trash`（Finder 同一个回收站）；
/// - Linux：优先 `gio trash`，没有就按 freedesktop 规范放到
///   `~/.local/share/Trash/files`；
/// - Windows：用 PowerShell + `Microsoft.VisualBasic.FileIO` 送进回收站。
///
/// 移动式实现会校验源确实不在了；Windows 走的是系统 API，同样校验。
pub fn trash(hub: &Hub, path: &str) -> Result<String> {
    let src = resolve_existing(&root(hub), path)?;
    if !src.exists() {
        return Err(Error::Other(format!("不存在: {path}")));
    }
    system_trash(&src)?;
    if src.exists() {
        return Err(Error::RemoveFailed(src));
    }
    Ok(String::new())
}

#[cfg(target_os = "macos")]
fn system_trash(src: &Path) -> Result<()> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| Error::Other("取不到 HOME，无法移到系统回收站".into()))?;
    trash_into(&home.join(".Trash"), src)
}

#[cfg(target_os = "linux")]
fn system_trash(src: &Path) -> Result<()> {
    // 优先用 gio（会同时写 Trash/info，桌面环境能正常还原）
    let ok = std::process::Command::new("gio")
        .args(["trash", "--"])
        .arg(src)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if ok {
        return Ok(());
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| Error::Other("取不到 HOME，无法移到系统回收站".into()))?;
    trash_into(&home.join(".local/share/Trash/files"), src)
}

#[cfg(target_os = "windows")]
fn system_trash(src: &Path) -> Result<()> {
    let p = src.to_string_lossy().replace('\'', "''");
    let cmd = format!(
        "Add-Type -AssemblyName Microsoft.VisualBasic; \
         if (Test-Path -LiteralPath '{p}' -PathType Container) {{ \
           [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('{p}','OnlyErrorDialogs','SendToRecycleBin') \
         }} else {{ \
           [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('{p}','OnlyErrorDialogs','SendToRecycleBin') \
         }}"
    );
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &cmd])
        .output()
        .map_err(|e| Error::Other(format!("调用系统回收站失败: {e}")))?;
    if !out.status.success() {
        return Err(Error::Other(format!(
            "移到系统回收站失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

/// 把 `src` 唯一地移进 `dir`（同名加序号）。macOS/Linux 的回收站就是普通目录，
/// 走这里；测试也用它把回收站换到临时目录，避免污染真实的 `~/.Trash`。
pub fn trash_into(dir: &Path, src: &Path) -> Result<()> {
    std::fs::create_dir_all(dir).map_err(|e| Error::io(dir, e))?;
    let name = src
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| Error::Other(format!("路径不合法: {}", src.to_string_lossy())))?
        .to_string();
    let mut dst = dir.join(&name);
    let mut n = 2;
    while dst.exists() {
        dst = dir.join(suffixed(&name, n));
        n += 1;
    }
    std::fs::rename(src, &dst).map_err(|e| Error::io(src, e))?;
    if src.exists() || !dst.exists() {
        return Err(Error::Other(format!(
            "移到回收站失败: {}",
            src.to_string_lossy()
        )));
    }
    Ok(())
}

fn suffixed(name: &str, n: u32) -> String {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => {
            format!("{stem} ({n}).{ext}")
        }
        _ => format!("{name} ({n})"),
    }
}

/// 复制结果：新路径（原文件不动，界面不需要改标签）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CopiedPath {
    pub from: String,
    pub to: String,
}

/// 在笔记内部**复制**若干文件/文件夹到 `target`；整批先校验，失败不动任何文件。
pub fn copy_into(hub: &Hub, paths: &[String], target: &str) -> Result<Vec<CopiedPath>> {
    let root = root(hub);
    std::fs::create_dir_all(&root).map_err(|e| Error::io(root.clone(), e))?;
    let canon_root = root.canonicalize().map_err(|e| Error::io(root.clone(), e))?;
    let dst_dir = Path::new(target)
        .canonicalize()
        .map_err(|e| Error::io(target, e))?;
    if !dst_dir.starts_with(&canon_root) || !dst_dir.is_dir() {
        return Err(Error::Other(format!("目标不在本地笔记目录内: {target}")));
    }

    let mut plan: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut taken: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    for p in paths {
        let src = resolve_existing(&root, p)?;
        if !src.exists() {
            return Err(Error::Other(format!("不存在: {p}")));
        }
        let name = src
            .file_name()
            .map(PathBuf::from)
            .ok_or_else(|| Error::Other(format!("路径不合法: {p}")))?;
        if src.parent() == Some(dst_dir.as_path()) && src.is_dir() {
            return Err(Error::Other(format!("不能把文件夹复制进它自己: {p}")));
        }
        if dst_dir.starts_with(&src) {
            return Err(Error::Other(format!("不能复制到自身或子目录: {p}")));
        }
        let dst = dst_dir.join(&name);
        if dst.exists() || !taken.insert(dst.clone()) {
            return Err(Error::Other(format!("目标已存在: {}", dst.to_string_lossy())));
        }
        plan.push((src, dst));
    }

    let mut out = Vec::with_capacity(plan.len());
    for (src, dst) in plan {
        copy_tree(&src, &dst)?;
        out.push(CopiedPath {
            from: src.to_string_lossy().to_string(),
            to: dst.to_string_lossy().to_string(),
        });
    }
    Ok(out)
}

/// 从**系统任意位置**导入文件/文件夹到 `target`（支持从访达拖进来）。
///
/// 源在 notes 之外，只读取、复制；不移动原文件（拖进来的通常是日志/截图，
/// 复制比移动安全）。符号链接一律拒绝，避免把不该带的东西带进来。
pub fn import_into(hub: &Hub, paths: &[String], target: &str) -> Result<Vec<CopiedPath>> {
    let root = root(hub);
    std::fs::create_dir_all(&root).map_err(|e| Error::io(root.clone(), e))?;
    let canon_root = root.canonicalize().map_err(|e| Error::io(root.clone(), e))?;
    let dst_dir = Path::new(target)
        .canonicalize()
        .map_err(|e| Error::io(target, e))?;
    if !dst_dir.starts_with(&canon_root) || !dst_dir.is_dir() {
        return Err(Error::Other(format!("目标不在本地笔记目录内: {target}")));
    }

    let mut plan: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut taken: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    for p in paths {
        let src = Path::new(p)
            .canonicalize()
            .map_err(|e| Error::io(p, e))?;
        if !src.exists() {
            return Err(Error::Other(format!("不存在: {p}")));
        }
        if dst_dir.starts_with(&src) {
            return Err(Error::Other(format!("不能把上级目录导入进来: {p}")));
        }
        let name = src
            .file_name()
            .map(PathBuf::from)
            .ok_or_else(|| Error::Other(format!("路径不合法: {p}")))?;
        let dst = dst_dir.join(&name);
        if dst.exists() || !taken.insert(dst.clone()) {
            return Err(Error::Other(format!("目标已存在: {}", dst.to_string_lossy())));
        }
        plan.push((src, dst));
    }

    let mut out = Vec::with_capacity(plan.len());
    for (src, dst) in plan {
        copy_tree(&src, &dst)?;
        out.push(CopiedPath {
            from: src.to_string_lossy().to_string(),
            to: dst.to_string_lossy().to_string(),
        });
    }
    Ok(out)
}

/// 递归复制；**不跟随符号链接**（遇到就报错，而不是悄悄复制到别处）。
fn copy_tree(src: &Path, dst: &Path) -> Result<()> {
    let md = std::fs::symlink_metadata(src).map_err(|e| Error::io(src, e))?;
    if md.file_type().is_symlink() {
        return Err(Error::Other(format!(
            "不支持复制符号链接: {}",
            src.to_string_lossy()
        )));
    }
    if md.is_dir() {
        std::fs::create_dir_all(dst).map_err(|e| Error::io(dst, e))?;
        for e in std::fs::read_dir(src).map_err(|e| Error::io(src, e))? {
            let e = e.map_err(|e| Error::io(src, e))?;
            copy_tree(&e.path(), &dst.join(e.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dst).map(|_| ()).map_err(|e| Error::io(dst, e))
    }
}
