-- Accountant (comptable) and auditor (commissaire aux comptes) accounts, used by the OHADA accounting module.
-- Harmless in the standard edition: the roles are only offered when ACCOUNTING_ENABLED=true.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'accountant';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'auditor';
