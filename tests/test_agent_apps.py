"""Failure controls for the installed Mosaic reader. No Hub or provider needed."""
from contextlib import nullcontext
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import agent_apps as apps
from installed import drive, hub, workbench


def cut(slot, rows):
    return {"tag": "Cut", "complete": True, "basis": "live", "value": {"tag": "Allowed"},
            "rows": [{"slot": slot, "value": hub.some(row)} for row in rows]}


def reader(board, history):
    def read(entry):
        return {"mosaic/board": board, "mosaic/strokes": history}[entry]
    return Mock(cut=read)


def sample():
    board = cut("board", [{"version": 1, "cells": "03" * 17 + "00" * 415}])
    stroke = {"version": 1, "device": "Agent (full paint)", "request": "ab" * 16,
              "undoes": hub.NONE, "undone_by": hub.NONE,
              "pixels": [{"at": i, "from": 0, "to": 3} for i in range(17)]}
    return board, cut("strokes", [stroke])


class InstalledAppChecks(unittest.TestCase):
    def test_only_reconcile_confirms_the_saved_template(self):
        with tempfile.TemporaryDirectory() as path:
            state = Path(path)
            url = "ws://localhost:5000/hirsel"
            key = hub.name("mosaic-place")
            reach = {"base": "http://p1.localhost:4000/hirsel", "place": {"text": "p1"}}
            current = dict(child=hub.some(dict(key=key, reach=reach)), active=True, activation=hub.some(17))
            template = hub.template("f" * 64)
            workbench.save(state / "mosaic-place.json", dict(current, url=url, key=key, template=template))
            session = Mock()
            session.call.return_value = current
            with patch.dict(os.environ, HUB_URL=url), patch.object(apps, "as_owner", return_value=nullcontext(session)) as owner:
                self.assertEqual(apps.installation(state), reach)
                owner.assert_called_once_with(state, url, ["reconcile"])
                session.call.assert_called_once_with("main/reconcile", key=key, template=template)
                for change in (dict(active=False), dict(activation=hub.some(18)), dict(child=hub.NONE)):
                    session.call.return_value = dict(current, **change)
                    with self.subTest(change=change), self.assertRaises(ValueError):
                        apps.installation(state)

    def test_untouched_board_requires_authorized_live_reads(self):
        board, strokes = cut("board", []), cut("strokes", [])
        self.assertEqual(apps.check_board(reader(board, strokes), 0), [])
        for change in (dict(basis="cached"), dict(value={"tag": "Refused"})):
            with self.subTest(change=change), self.assertRaises(AssertionError):
                apps.check_board(reader(dict(board, **change), strokes), 0)

    def test_wrong_cell_duplicate_stroke_and_forged_history_fail(self):
        self.assertEqual(apps.check_board(reader(*sample()), 1), ["ab" * 16])
        for fault in ("untouched", "duplicate", "pixel", "device", "version", "request", "undo"):
            board, history = sample()
            stroke = history["rows"][0]["value"]["value"]
            if fault == "untouched":
                board["rows"][0]["value"]["value"]["cells"] = "03" * 17 + "00" * 414 + "01"
            elif fault == "duplicate":
                history["rows"] *= 2
            elif fault == "pixel":
                stroke["pixels"][4]["from"] = 2
            elif fault == "device":
                stroke["device"] = "Agent (small sketch)"
            elif fault == "version":
                stroke["version"] = 2
            elif fault == "request":
                stroke["request"] = ""
            else:
                stroke["undone_by"] = hub.some(2)
            with self.subTest(fault=fault), self.assertRaises(AssertionError):
                apps.check_board(reader(board, history), 1)

    def test_recovered_history_preserves_the_original_request_sequence(self):
        board, history = sample()
        requests = ["ab" * 16]
        for i, colour in enumerate((5, 7, 9)):
            requests.append(bytes([i + 1] * 16).hex())
            history["rows"].insert(0, {"slot": "strokes", "value": hub.some({
                "version": i + 2, "request": requests[-1], "device": "Agent (small sketch)",
                "pixels": [{"at": i, "from": 3, "to": colour}], "undoes": hub.NONE, "undone_by": hub.NONE,
            })})
        board = cut("board", [{"version": 4, "cells": "050709" + "03" * 14 + "00" * 415}])
        self.assertEqual(apps.check_board(reader(board, history), 4), requests)
        history["rows"][0]["value"]["value"]["request"] = requests[0]
        with self.assertRaises(AssertionError):
            apps.check_board(reader(board, history), 4)

    def test_restart_requires_a_new_hub_revision_before_sending(self):
        with patch.object(apps, "hub_revision", return_value="same"), patch.object(apps, "installation") as lookup:
            with self.assertRaisesRegex(AssertionError, "Restart"):
                apps.recover(None, {"revision": "same"})
            lookup.assert_not_called()

    def test_denial_must_match_the_actual_reason(self):
        client = Mock()
        client.call.side_effect = drive.Refused({"tag": "Invalid"})
        with self.assertRaises(AssertionError):
            apps.refused(client, "old", "paint", "{}")
        client.call.side_effect = drive.Refused({"tag": "Conflict"})
        apps.refused(client, "old", "paint", "{}", "Conflict")
