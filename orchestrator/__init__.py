"""Group task orchestration for Chain Launch.

The orchestrator is the control plane above the single-dispatch router. It
plans bounded DAGs, admits only target-session bound collaborators, never
replaces the router's capability gate, and verifies early receipts before
unblocking downstream work.
"""
from .engine import OrchestrationError, Orchestrator, RouterExecutor, RuleVerifier, DEFAULT_BUDGET

__all__ = ["OrchestrationError", "Orchestrator", "RouterExecutor", "RuleVerifier", "DEFAULT_BUDGET"]
