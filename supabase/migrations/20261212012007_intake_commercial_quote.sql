-- Recognising an offer is separate from confirming a sale. Keep the existing
-- accepted_quote source trigger and all previous classifications unchanged.
alter table public.affaire_intake_documents
  drop constraint affaire_intake_documents_document_kind_check,
  add constraint affaire_intake_documents_document_kind_check check (
    document_kind in ('dpgf', 'commercial_quote', 'accepted_quote', 'plans', 'cctp', 'bpu_dqe', 'annexes', 'emails', 'a_classer')
  );
