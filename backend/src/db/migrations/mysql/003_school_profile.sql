-- School name and logo printed at the top of every report. One row only (id = 1).
-- The logo is a small image stored as a data URL, so it is part of the database backups.
CREATE TABLE school_profile (
  id         INT PRIMARY KEY,
  name       VARCHAR(120) NOT NULL DEFAULT '',
  logo       MEDIUMTEXT NULL,
  CONSTRAINT school_profile_single CHECK (id = 1)
);
INSERT INTO school_profile (id) VALUES (1);
