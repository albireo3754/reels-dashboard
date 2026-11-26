ALTER TABLE instructions ADD COLUMN parent_id text REFERENCES instructions(id);
--> statement-breakpoint
ALTER TABLE instructions ADD COLUMN agent text CONSTRAINT instructions_agent CHECK (agent IS NULL OR agent IN ('makima','reze'));
--> statement-breakpoint
CREATE INDEX instructions_parent ON instructions(parent_id);
