package main

import "karte/internal/rageval"

func (a *App) GetRAGEvalDatasets() []rageval.DatasetInfo {
	return rageval.Datasets()
}

func (a *App) RunRAGEval(request rageval.Request) (rageval.Result, error) {
	return rageval.Run(request)
}
