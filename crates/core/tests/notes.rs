//! 本地笔记：普通文件夹的建/改名/删，以及路径安全。

use gws_core::hub::{Hub, InitOptions};
use gws_core::notes;

fn hub(dir: &std::path::Path) -> Hub {
    Hub::init(dir, InitOptions::default()).unwrap()
}

#[test]
fn folder_management_roundtrip() {
    let tmp = tempfile::tempdir().unwrap();
    let hub = hub(&tmp.path().join("hub"));
    let root = notes::ensure_root(&hub).unwrap();

    // 建文件夹、建文件（自动补 .md）
    let dir = notes::mkdir(&hub, &root, "日志").unwrap();
    assert!(std::path::Path::new(&dir).is_dir());
    let file = notes::create_file(&hub, &dir, "排查记录.md").unwrap();
    assert!(file.ends_with("排查记录.md"));
    assert!(std::path::Path::new(&file).is_file());

    // 重命名文件：不带扩展名也保留原后缀
    let renamed = notes::rename(&hub, &file, "最终结论").unwrap();
    assert!(renamed.ends_with("最终结论.md"));
    assert!(!std::path::Path::new(&file).exists());
    assert!(std::path::Path::new(&renamed).exists());

    // 重命名文件夹
    let renamed_dir = notes::rename(&hub, &dir, "线上日志").unwrap();
    assert!(renamed_dir.ends_with("线上日志"));
    assert!(std::path::Path::new(&renamed_dir).is_dir());

    // 删除文件夹（递归），并校验确实消失
    notes::delete(&hub, &renamed_dir).unwrap();
    assert!(!std::path::Path::new(&renamed_dir).exists());
    assert!(std::path::Path::new(&root).is_dir(), "只删目标，不动 notes 根");
}

#[test]
fn folder_management_rejects_outside_paths_and_duplicates() {
    let tmp = tempfile::tempdir().unwrap();
    let hub = hub(&tmp.path().join("hub"));
    let root = notes::ensure_root(&hub).unwrap();
    notes::mkdir(&hub, &root, "重复").unwrap();

    // 重名
    assert!(notes::mkdir(&hub, &root, "重复").is_err());
    // 路径穿越：父目录必须真在 notes 根里
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let err = notes::create_file(&hub, &outside.to_string_lossy(), "x").unwrap_err().to_string();
    assert!(err.contains("不在本地笔记目录内"), "{err}");
    // 名字不合法
    assert!(notes::mkdir(&hub, &root, "..").is_err());
    // 删除笔记根本身不允许（父目录不在根内）
    assert!(notes::delete(&hub, &root).is_err());
}

#[test]
fn delete_does_not_follow_symlinks_outside() {
    #[cfg(unix)]
    {
        let tmp = tempfile::tempdir().unwrap();
        let hub = hub(&tmp.path().join("hub"));
        let root = notes::ensure_root(&hub).unwrap();
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("重要.txt"), "别删").unwrap();
        std::os::unix::fs::symlink(&outside, std::path::Path::new(&root).join("外链")).unwrap();

        notes::delete(&hub, &std::path::Path::new(&root).join("外链").to_string_lossy()).unwrap();
        assert!(!std::path::Path::new(&root).join("外链").exists(), "链接本身要删掉");
        assert!(outside.join("重要.txt").is_file(), "链接指向的内容不能动");
    }
}

#[test]
fn move_into_folder_roundtrip_and_guards() {
    let tmp = tempfile::tempdir().unwrap();
    let hub = hub(&tmp.path().join("hub"));
    let root = notes::ensure_root(&hub).unwrap();
    let a = std::path::Path::new(&root).join("A");
    let b = std::path::Path::new(&root).join("B");
    std::fs::create_dir_all(&a).unwrap();
    std::fs::create_dir_all(&b).unwrap();
    let f = notes::create_file(&hub, &a.to_string_lossy(), "记录.md").unwrap();
    let g = notes::create_file(&hub, &root, "零散.md").unwrap();

    // 批量移动：文件 + 另一个文件
    let moved = notes::move_into(
        &hub,
        &[f.clone(), g.clone()],
        &b.to_string_lossy(),
    )
    .unwrap();
    assert_eq!(moved.len(), 2);
    assert!(std::path::Path::new(&moved[0].to).is_file());
    assert!(!std::path::Path::new(&f).exists());
    assert!(std::path::Path::new(&moved[0].to).starts_with(&b));

    // 已经在目标里 → 跳过（不报错）
    let again = notes::move_into(&hub, std::slice::from_ref(&moved[0].to), &b.to_string_lossy()).unwrap();
    assert!(again.is_empty());

    // 目标已存在同名文件 → 报错且不动
    let dup = notes::create_file(&hub, &root, "零散.md").unwrap();
    let err = notes::move_into(&hub, std::slice::from_ref(&dup), &b.to_string_lossy()).unwrap_err().to_string();
    assert!(err.contains("目标已存在"), "{err}");
    assert!(std::path::Path::new(&dup).exists(), "失败时不能动源文件");

    // 文件夹不能拖进自己的子目录
    let sub = a.join("sub");
    std::fs::create_dir_all(&sub).unwrap();
    let err = notes::move_into(&hub, &[a.to_string_lossy().to_string()], &sub.to_string_lossy())
        .unwrap_err()
        .to_string();
    assert!(err.contains("自身或子目录"), "{err}");

    // 越界目标
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    assert!(notes::move_into(&hub, std::slice::from_ref(&dup), &outside.to_string_lossy()).is_err());
}

#[test]
fn create_file_requires_an_extension() {
    let tmp = tempfile::tempdir().unwrap();
    let hub = hub(&tmp.path().join("hub"));
    let root = notes::ensure_root(&hub).unwrap();

    let err = notes::create_file(&hub, &root, "忘记后缀").unwrap_err().to_string();
    assert!(err.contains("需要带后缀"), "{err}");
    assert!(notes::create_file(&hub, &root, "a.").is_err(), "空后缀也不行");
    assert!(notes::create_file(&hub, &root, "笔记.md").is_ok());
}

#[test]
fn delete_goes_to_trash_with_unique_names() {
    let tmp = tempfile::tempdir().unwrap();
    let hub = hub(&tmp.path().join("hub"));
    let root = notes::ensure_root(&hub).unwrap();
    // 测试里用临时「回收站」，别污染真实的 ~/.Trash
    let trash = tmp.path().join("Trash");

    let a = notes::create_file(&hub, &root, "记录.md").unwrap();
    notes::trash_into(&trash, std::path::Path::new(&a)).unwrap();
    assert!(!std::path::Path::new(&a).exists());
    assert!(trash.join("记录.md").is_file());

    // 再删同名：进回收站时加序号，不覆盖
    let b = notes::create_file(&hub, &root, "记录.md").unwrap();
    notes::trash_into(&trash, std::path::Path::new(&b)).unwrap();
    assert!(trash.join("记录 (2).md").is_file());
    assert!(trash.join("记录.md").is_file());
}

#[test]
fn copy_into_and_import_roundtrip() {
    let tmp = tempfile::tempdir().unwrap();
    let hub = hub(&tmp.path().join("hub"));
    let root = notes::ensure_root(&hub).unwrap();
    let a = notes::mkdir(&hub, &root, "A").unwrap();
    let b = notes::mkdir(&hub, &root, "B").unwrap();
    let f = notes::create_file(&hub, &a, "x.md").unwrap();

    // 内部复制：原文件还在
    let copied = notes::copy_into(&hub, std::slice::from_ref(&f), &b).unwrap();
    assert_eq!(copied.len(), 1);
    assert!(std::path::Path::new(&f).exists());
    assert!(std::path::Path::new(&copied[0].to).is_file());

    // 重名 → 报错且不复制
    assert!(notes::copy_into(&hub, std::slice::from_ref(&f), &b).is_err());

    // 从外部导入（模拟从访达拖进来）
    let outside = tmp.path().join("外部.txt");
    std::fs::write(&outside, "log").unwrap();
    let imported =
        notes::import_into(&hub, &[outside.to_string_lossy().to_string()], &b).unwrap();
    assert!(std::path::Path::new(&imported[0].to).is_file());
    assert_eq!(std::fs::read_to_string(&imported[0].to).unwrap(), "log");
    assert!(outside.is_file(), "导入是复制，不动原文件");
}
