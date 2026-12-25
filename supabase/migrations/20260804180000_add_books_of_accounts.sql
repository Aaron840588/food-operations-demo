-- Migration: Add Books of Accounts Assistant tables
-- Date: 2026-08-04

CREATE TABLE IF NOT EXISTS manual_book_templates (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    book_type VARCHAR(50) NOT NULL,
    columns_json TEXT NOT NULL DEFAULT '[]',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_manual_book_templates_name ON manual_book_templates(name);
CREATE INDEX IF NOT EXISTS idx_manual_book_templates_type ON manual_book_templates(book_type);
CREATE INDEX IF NOT EXISTS idx_manual_book_templates_active ON manual_book_templates(is_active);

CREATE TABLE IF NOT EXISTS book_import_batches (
    id SERIAL PRIMARY KEY,
    filename VARCHAR(255) NOT NULL,
    total_rows INTEGER NOT NULL DEFAULT 0,
    successful_rows INTEGER NOT NULL DEFAULT 0,
    total_sales_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    total_expenses_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'Committed',
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS book_transactions (
    id SERIAL PRIMARY KEY,
    transaction_type VARCHAR(20) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'For Review',
    transaction_date DATE NOT NULL,
    customer_or_payee VARCHAR(255) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category VARCHAR(100) NOT NULL DEFAULT 'Other',
    classification VARCHAR(100) NOT NULL DEFAULT 'Business Expense',
    amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    payment_method VARCHAR(50) NOT NULL DEFAULT 'Cash',
    reference_number VARCHAR(100) NOT NULL DEFAULT '',
    receipt_photo_url TEXT,
    notes TEXT NOT NULL DEFAULT '',
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    written_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    book_template_id INTEGER REFERENCES manual_book_templates(id) ON DELETE SET NULL,
    written_book_type VARCHAR(100),
    written_page_number INTEGER,
    written_line_number INTEGER,
    date_written DATE,
    import_batch_id INTEGER REFERENCES book_import_batches(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_book_transactions_type ON book_transactions(transaction_type);
CREATE INDEX IF NOT EXISTS idx_book_transactions_status ON book_transactions(status);
CREATE INDEX IF NOT EXISTS idx_book_transactions_date ON book_transactions(transaction_date);
CREATE INDEX IF NOT EXISTS idx_book_transactions_category ON book_transactions(category);
CREATE INDEX IF NOT EXISTS idx_book_transactions_classification ON book_transactions(classification);
CREATE INDEX IF NOT EXISTS idx_book_transactions_method ON book_transactions(payment_method);
CREATE INDEX IF NOT EXISTS idx_book_transactions_creator ON book_transactions(created_by_user_id);

CREATE TABLE IF NOT EXISTS book_transaction_audits (
    id SERIAL PRIMARY KEY,
    transaction_id INTEGER NOT NULL REFERENCES book_transactions(id) ON DELETE CASCADE,
    action VARCHAR(50) NOT NULL,
    old_values_json TEXT NOT NULL DEFAULT '{}',
    new_values_json TEXT NOT NULL DEFAULT '{}',
    change_reason TEXT NOT NULL DEFAULT '',
    performed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    performed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_book_audits_tx ON book_transaction_audits(transaction_id);
CREATE INDEX IF NOT EXISTS idx_book_audits_action ON book_transaction_audits(action);

CREATE TABLE IF NOT EXISTS monthly_book_closes (
    id SERIAL PRIMARY KEY,
    year_month VARCHAR(7) UNIQUE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'Open',
    digital_sales_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
    digital_expenses_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
    handwritten_sales_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
    handwritten_expenses_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
    reconciliation_difference NUMERIC(12, 2) NOT NULL DEFAULT 0,
    locked_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    locked_at TIMESTAMP WITH TIME ZONE,
    reopened_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reopened_at TIMESTAMP WITH TIME ZONE,
    reopen_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_monthly_closes_ym ON monthly_book_closes(year_month);
CREATE INDEX IF NOT EXISTS idx_monthly_closes_status ON monthly_book_closes(status);
