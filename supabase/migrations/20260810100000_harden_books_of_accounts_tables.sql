-- Harden and index the Books of Accounts tables introduced on 2026-08-04.
-- These tables are backend-only. RLS intentionally has no Data API policies,
-- so anonymous/authenticated PostgREST roles cannot read or mutate book data.

ALTER TABLE IF EXISTS manual_book_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS book_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS book_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS book_transaction_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS monthly_book_closes ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_manual_book_templates_creator
    ON manual_book_templates(created_by_user_id);

CREATE INDEX IF NOT EXISTS idx_book_import_batches_creator
    ON book_import_batches(created_by_user_id);

CREATE INDEX IF NOT EXISTS idx_book_transactions_reviewer
    ON book_transactions(reviewed_by_user_id);
CREATE INDEX IF NOT EXISTS idx_book_transactions_writer
    ON book_transactions(written_by_user_id);
CREATE INDEX IF NOT EXISTS idx_book_transactions_template
    ON book_transactions(book_template_id);
CREATE INDEX IF NOT EXISTS idx_book_transactions_import_batch
    ON book_transactions(import_batch_id);

CREATE INDEX IF NOT EXISTS idx_book_audits_performer
    ON book_transaction_audits(performed_by_user_id);

CREATE INDEX IF NOT EXISTS idx_monthly_closes_locker
    ON monthly_book_closes(locked_by_user_id);
CREATE INDEX IF NOT EXISTS idx_monthly_closes_reopener
    ON monthly_book_closes(reopened_by_user_id);
