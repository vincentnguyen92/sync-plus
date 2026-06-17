# CUSTOM SYNC TOOL (Google Drive / Dropbox)

---

## 1. Mục tiêu

Xây dựng tool:

- Chọn thư mục bất kỳ trên máy
- Tự động sync lên Google Drive hoặc Dropbox
- Có khả năng:
  - Ignore file/folder
  - Tối ưu theo use case riêng
  - Sync thông minh (tránh upload dư thừa)

---

## 2. Kiến trúc tổng thể

Luồng hoạt động:

```
File System
  → File Watcher
  → Filter (.syncignore)
  → Sync Engine
  → Upload Queue
  → Cloud API (Google Drive / Dropbox)
```

---

## 3. Thành phần chính

### 3.1 File Watcher

Theo dõi thay đổi:

- Tạo file
- Sửa file
- Xóa file

Gợi ý:

- Python: `watchdog`
- Node.js: `chokidar`

### 3.2 Ignore System

File cấu hình: `.syncignore` (giống Git)

Ví dụ rule:

```
node_modules/
*.log
*.tmp
.env
```

Chức năng:

- Bỏ qua file không cần sync
- Giảm băng thông
- Tăng tốc sync

### 3.3 Sync Engine

Logic xử lý:

- File mới → upload
- File sửa → update
- File xóa → delete trên cloud

So sánh bằng:

- timestamp
- hoặc hash (MD5)

### 3.4 Upload Queue

- Hàng đợi upload
- Hỗ trợ:
  - Multi-thread
  - Retry khi lỗi
  - Giới hạn tốc độ nếu cần

### 3.5 Cloud Adapter

**Google Drive:**

- Dùng Google Drive API
- OAuth 2.0

**Dropbox:**

- Dùng Dropbox API
- Token auth

---

## 4. Feature (theo version)

### Version 1 (MVP)

- Chọn 1 folder
- Sync 1 chiều (local → cloud)
- Upload file mới / sửa
- Hỗ trợ `.syncignore`

### Version 2

- Sync nhiều folder
- Multi-thread upload
- Log trạng thái

### Version 3

- Sync 2 chiều
- Xử lý conflict
- Version file

### Advanced (optional)

- Nén file trước khi upload
- Mã hóa file
- Sync theo lịch
- Ưu tiên file quan trọng

---

## 5. Use case tối ưu

**Dev:**

- Ignore: `node_modules/`, `build/`, `.git/`

**Media:**

- Sync: `edited/`
- Ignore: `raw/`, `temp/`

**Backup:**

- Sync theo lịch
- Chỉ upload file thay đổi

---

## 6. Vấn đề cần xử lý

### Conflict

- File bị sửa ở cả local và cloud
- Giải pháp:
  - rename (conflict copy)
  - versioning

### API Limit

- Google / Dropbox giới hạn request
- Giải pháp:
  - queue
  - retry

### Hiệu năng

- Nhiều file nhỏ → chậm
- Giải pháp:
  - batch
  - zip trước khi upload

---

## 7. Tech stack

**Node.js:**

- `chokidar`
- `axios` / SDK

---

## 8. Cấu trúc project

```
sync-tool/
├── watcher/
├── engine/
├── uploader/
├── adapters/
│   ├── gdrive/
│   └── dropbox/
├── ignore/
├── db/
└── main.py
```

---

## 9. Roadmap

| Step | Việc cần làm |
|------|--------------|
| 1    | Watch folder, upload file đơn giản |
| 2    | Thêm ignore, thêm queue |
| 3    | Multi-thread upload |
| 4    | 2-way sync |

---

## 10. Insight quan trọng

- Không thể vượt giới hạn của Google Drive hoặc Dropbox
- Nhưng có thể:
  - Sync thông minh hơn
  - Nhanh hơn trong thực tế
  - Tối ưu theo nhu cầu riêng

---

## 11. Kết luận

Tool này:

- Không thay thế Google Drive / Dropbox
- Nhưng:
  - Mạnh hơn về custom logic
  - Phù hợp dev / power user
