package storage_test

import "github.com/tiagofur/muebles-backend/internal/audit"

// Every real writer of this suite fails if it stores a detail that the audit
// vocabulary does not declare (#461).
func init() { audit.Strict = true }
