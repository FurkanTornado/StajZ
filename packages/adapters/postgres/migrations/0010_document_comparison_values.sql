ALTER TABLE analysis_runs
  ADD COLUMN document_comparison_values jsonb
  CHECK (document_comparison_values IS NULL OR jsonb_typeof(document_comparison_values) = 'object');
