"""Imports a script that has no .py extension, for the shell suites' inline Python."""
import importlib.machinery
import importlib.util
import sys


def load_script(name, path):
    spec = importlib.util.spec_from_loader(name, importlib.machinery.SourceFileLoader(name, path))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module
