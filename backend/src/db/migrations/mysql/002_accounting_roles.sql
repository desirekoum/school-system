-- Accountant and auditor accounts (OHADA accounting module); offered only when ACCOUNTING_ENABLED=true
ALTER TABLE users MODIFY role ENUM('admin','principal','registrar','bursar','cashier','teacher','homeroom','accountant','auditor') NOT NULL;
