package audit

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// TestEveryWriterUsesTheCatalog reads the writers themselves: an event type or
// a detail added without declaring it would silently lose its data in
// production, so it fails here first.
func TestEveryWriterUsesTheCatalog(t *testing.T) {
	events := 0
	for _, root := range []string{"../api", "../application", "../storage", "../../cmd"} {
		err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
			if err != nil {
				return err
			}
			for _, decl := range file.Decls {
				if fn, ok := decl.(*ast.FuncDecl); ok && fn.Body != nil {
					events += checkWriter(t, path, fn)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if events < 60 {
		t.Fatalf("found only %d writers: the guard no longer sees them", events)
	}
}

func checkWriter(t *testing.T, path string, fn *ast.FuncDecl) int {
	keysOf := map[string][]string{}
	ast.Inspect(fn.Body, func(node ast.Node) bool {
		assign, ok := node.(*ast.AssignStmt)
		if !ok || len(assign.Lhs) != 1 || len(assign.Rhs) != 1 {
			return true
		}
		switch left := assign.Lhs[0].(type) {
		case *ast.Ident:
			keysOf[left.Name] = append(keysOf[left.Name], mapKeys(assign.Rhs[0])...)
		case *ast.IndexExpr:
			if name, ok := left.X.(*ast.Ident); ok {
				if key, ok := literal(left.Index); ok {
					keysOf[name.Name] = append(keysOf[name.Name], key)
				}
			}
		}
		return true
	})
	found := 0
	check := func(event, details ast.Expr) {
		eventType, ok := literal(event)
		if !ok {
			return
		}
		found++
		definition, known := Lookup(eventType)
		if !known {
			t.Errorf("%s: %s writes undeclared event %q", path, fn.Name.Name, eventType)
			return
		}
		keys := mapKeys(details)
		if name, ok := details.(*ast.Ident); ok {
			keys = keysOf[name.Name]
		}
		for _, key := range keys {
			if _, declared := definition.field(key); !declared && key != "request_id" {
				t.Errorf("%s: %s writes undeclared detail %s.%s", path, fn.Name.Name, eventType, key)
			}
		}
	}
	ast.Inspect(fn.Body, func(node ast.Node) bool {
		switch typed := node.(type) {
		case *ast.CompositeLit:
			if !strings.HasSuffix(typeName(typed.Type), "SecurityAuditEvent") {
				return true
			}
			var event, details ast.Expr
			for _, element := range typed.Elts {
				pair, ok := element.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				switch pair.Key.(*ast.Ident).Name {
				case "EventType":
					event = pair.Value
				case "Details":
					details = pair.Value
				}
			}
			if event != nil {
				check(event, details)
			}
		case *ast.CallExpr:
			if selector, ok := typed.Fun.(*ast.SelectorExpr); ok && len(typed.Args) == 6 &&
				(selector.Sel.Name == "audit" || selector.Sel.Name == "auditRequired") {
				check(typed.Args[1], typed.Args[5])
			}
		}
		return true
	})
	return found
}

func typeName(expr ast.Expr) string {
	switch typed := expr.(type) {
	case *ast.Ident:
		return typed.Name
	case *ast.SelectorExpr:
		return typed.Sel.Name
	}
	return ""
}

func literal(expr ast.Expr) (string, bool) {
	basic, ok := expr.(*ast.BasicLit)
	if !ok || basic.Kind != token.STRING {
		return "", false
	}
	value, err := strconv.Unquote(basic.Value)
	return value, err == nil
}

func mapKeys(expr ast.Expr) []string {
	composite, ok := expr.(*ast.CompositeLit)
	if !ok {
		return nil
	}
	keys := []string{}
	for _, element := range composite.Elts {
		if pair, ok := element.(*ast.KeyValueExpr); ok {
			if key, ok := literal(pair.Key); ok {
				keys = append(keys, key)
			}
		}
	}
	return keys
}

var (
	auditInsert    = regexp.MustCompile(`(?s)INSERT INTO security_audit_events.*?;`)
	quotedEvent    = regexp.MustCompile(`'([a-z0-9]+(?:_[a-z0-9]+)+)'`)
	eventArguments = regexp.MustCompile(`'((?:session|device)_revoked_[a-z_]+)'`)
)

// Database functions write events without passing through Encode, so their
// types and keys are checked where they are defined.
func TestEveryDatabaseWriterUsesTheCatalog(t *testing.T) {
	files, err := filepath.Glob("../../db/migration/*.up.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("migrations not found: %v", err)
	}
	found := 0
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, match := range eventArguments.FindAllStringSubmatch(string(raw), -1) {
			if _, known := Lookup(match[1]); !known {
				t.Errorf("%s passes undeclared event %q", path, match[1])
			}
		}
		for _, statement := range auditInsert.FindAllString(string(raw), -1) {
			found++
			head, object, _ := strings.Cut(statement, "jsonb_build_object(")
			_, values, _ := strings.Cut(head, "VALUES")
			keys := objectKeys(object)
			for _, match := range quotedEvent.FindAllStringSubmatch(values, -1) {
				definition, known := Lookup(match[1])
				if !known {
					t.Errorf("%s writes undeclared event %q", path, match[1])
					continue
				}
				for _, key := range keys {
					if _, declared := definition.field(key); !declared && key != "request_id" {
						t.Errorf("%s writes undeclared detail %s.%s", path, match[1], key)
					}
				}
			}
		}
	}
	if found < 10 {
		t.Fatalf("found only %d database writers: the guard no longer sees them", found)
	}
}

// objectKeys returns the keys of a jsonb_build_object argument list: the even
// positions at its first level.
func objectKeys(arguments string) []string {
	keys := []string{}
	depth, start, position, quoted := 0, 0, 0, false
	flush := func(end int) {
		if position%2 == 0 {
			keys = append(keys, strings.Trim(strings.TrimSpace(arguments[start:end]), "'"))
		}
		position++
		start = end + 1
	}
	for i, char := range arguments {
		switch {
		case char == '\'':
			quoted = !quoted
		case quoted:
		case char == '(':
			depth++
		case char == ')' && depth == 0:
			flush(i)
			return keys
		case char == ')':
			depth--
		case char == ',' && depth == 0:
			flush(i)
		}
	}
	return keys
}
