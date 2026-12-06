Feature: Sheet music loading and note coloring
  As a pianist practicing sight-reading
  I want the app to load real MusicXML excerpts from the local SQLite database
  And render grand-staff sheet music with green, amber, and red note feedback

  Scenario: Opening the app loads the Rust WASM engine and renders real sheet music
    Given I open the PianoSightRead app
    Then the engine status badge shows "sightread-engine"
    And the sheet music container renders an SVG score
    And rendered SVG notes are mapped to canonical score events

  Scenario: Simulating grading colors rendered noteheads and reset clears them
    Given I open the PianoSightRead app
    When I click the Simulate Grading button
    Then rendered noteheads include "correct", "timing_off", and "missed" grades
    When I click the Reset Colors button
    Then no rendered noteheads have active error grades

  Scenario: Switching to the next excerpt loads a different piece
    Given I open the PianoSightRead app
    When I click the Next Excerpt button
    Then the displayed excerpt title changes and renders an SVG score
