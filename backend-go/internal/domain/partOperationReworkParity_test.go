package domain

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// #1834 A11 — contracts/partOperationRework.contract.json, shared with
// packages/domain/src/partExecution.test.ts.
type reworkContract struct {
	Route []PartOperationType `json:"route"`
	Cases []struct {
		Name       string                `json:"name"`
		Operations []PartOperationStatus `json:"operations"`
		Steps      []struct {
			Rework  *string           `json:"rework"`
			Advance PartOperationType `json:"advance"`
			Changed *bool             `json:"changed"`
			Expect  struct {
				Status                PartInstanceStatus    `json:"status"`
				Operations            []PartOperationStatus `json:"operations"`
				CurrentOperationIndex int                   `json:"currentOperationIndex"`
			} `json:"expect"`
		} `json:"steps"`
	} `json:"cases"`
}

func TestPartOperationReworkFixtureParity(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "partOperationRework.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var contract reworkContract
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	for _, c := range contract.Cases {
		t.Run(c.Name, func(t *testing.T) {
			part := PartInstance{ID: "p1", Status: PartInstanceStatusReadyForAssembly}
			for i, status := range c.Operations {
				part.RequiredOperations = append(part.RequiredOperations, PartOperation{Type: contract.Route[i], Status: status, Sequence: i + 1})
			}
			for i, step := range c.Steps {
				var changed bool
				if step.Rework != nil {
					part, changed = TriggerPartRework(part, "rework", "falla", PartOperationType(*step.Rework))
					if !changed {
						t.Fatalf("step %d: rework did not apply", i)
					}
				} else {
					part, changed = AdvancePartOperation(part, step.Advance, OperatorDetails{At: at})
					if step.Changed != nil && changed != *step.Changed {
						t.Fatalf("step %d: advance %s changed=%v, want %v", i, step.Advance, changed, *step.Changed)
					}
				}
				got := make([]PartOperationStatus, len(part.RequiredOperations))
				for j, op := range part.RequiredOperations {
					got[j] = op.Status
				}
				if part.Status != step.Expect.Status || part.CurrentOperationIndex != step.Expect.CurrentOperationIndex || !equalStatuses(got, step.Expect.Operations) {
					t.Fatalf("step %d: got status=%s ops=%v current=%d, want %s %v %d", i,
						part.Status, got, part.CurrentOperationIndex, step.Expect.Status, step.Expect.Operations, step.Expect.CurrentOperationIndex)
				}
			}
		})
	}
}

func equalStatuses(a, b []PartOperationStatus) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
