import unittest
from uuid import uuid4

from pydantic import ValidationError

from backend.main import EventLabelSelection
from backend.personalization import Label


class LabelTests(unittest.TestCase):
    def test_accepts_hex_colors_and_defaults_to_purple(self):
        self.assertEqual(Label(name="Work").color, "#5145BD")
        for color in ("#abc", "#1234", "#00ff80", "#00ff80aa"):
            self.assertEqual(Label(name="Work", color=color).color, color.upper())
        with self.assertRaises(ValidationError):
            Label(name="Work", color="red")

    def test_event_label_selection_allows_zero_or_one_label(self):
        EventLabelSelection(label_ids=[])
        EventLabelSelection(label_ids=[uuid4()])
        with self.assertRaises(ValidationError):
            EventLabelSelection(label_ids=[uuid4(), uuid4()])
