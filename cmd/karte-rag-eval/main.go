// karte-rag-eval reports the synthetic lexical baseline as JSON.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"karte/internal/rageval"
)

func main() {
	var request rageval.Request
	flag.StringVar(&request.Dataset, "dataset", "karte-context-v1", "Evaluation dataset ID")
	flag.StringVar(&request.Project, "project", "research", "Evaluation project")
	flag.IntVar(&request.TopK, "top-k", 5, "Maximum number of results per question")
	flag.BoolVar(&request.WithAnswer, "with-answer", false, "Verify an extractive answer from each top result")
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}
	result, err := rageval.Run(request)
	if err == nil {
		err = json.NewEncoder(os.Stdout).Encode(result)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
