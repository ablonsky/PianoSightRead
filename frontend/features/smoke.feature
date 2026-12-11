Feature: Sight-reading practice loop, adaptive rating, and Wait Mode
  As a pianist practicing sight-reading offline
  I want to read real sheet music, get pitch and rhythm grades, review mistakes while the next piece preloads, and practice tricky bars in unrated Wait Mode

  Scenario: Opening the app loads the Rust WASM engine and renders a calibrated excerpt
    Given I open the PianoSightRead app
    Then the engine status badge shows "sightread-engine"
    And the sheet music container renders an SVG score
    And rendered SVG notes are mapped to canonical score events
    And the excerpt displays its composer and public-domain source

  Scenario: Completing a rated sight-reading attempt reveals colored review, updates rating, and preloads the next excerpt
    Given I open the PianoSightRead app
    When I simulate a "good" rated sight-reading performance
    Then the review drawer displays pitch, rhythm, and updated rating
    And rendered SVG noteheads show graded feedback
    And the current excerpt stays displayed while the next excerpt preloads
    When I click Next Sight-Reading Excerpt from the review drawer
    Then a different unseen excerpt is displayed cleanly

  Scenario: Practicing in unrated Wait Mode advances chord-by-chord without changing rating
    Given I open the PianoSightRead app
    When I enter unrated Wait Mode
    And I play the next Wait Mode chord via the simulator
    Then Wait Mode advances to step 1 and colors the played notes green
    And my sight-reading rating remains unchanged

  Scenario: QWERTY simulated piano keys S and G register reliably
    Given I open the PianoSightRead app
    When I enable the QWERTY piano simulator
    And I press keyboard key "KeyS"
    Then the simulated last played note shows "D4"
    When I press keyboard key "KeyG"
    Then the simulated last played note shows "G4"

  Scenario: Retrying an excerpt in regular tempo from Review starts an unrated count-in
    Given I open the PianoSightRead app
    When I simulate a "good" rated sight-reading performance
    And I click Try Again in Tempo from the review drawer
    Then the count-in banner appears on the same excerpt

  Scenario: Navigating Home and viewing a tall excerpt keeps bottom controls visible while allowing scroll
    Given I open the PianoSightRead app
    When I select an excerpt matching "BWV 846"
    Then the sheet music stage is scrollable and the practice action bar stays inside the viewport
    When I navigate back to the Home screen
    Then the Home screen is displayed cleanly

  Scenario: Progress modal displays rating trend chart and corpus coverage after a rated read
    Given I open the PianoSightRead app
    When I simulate a "good" rated sight-reading performance
    And I open the Progress and Skills modal
    Then the rating trend chart and corpus summary are visible

  Scenario: Browsing the Home Library filters Christmas music, opens Unrated by default, and marks played pieces
    Given I open the PianoSightRead app on the Home screen
    When I open the Music Library and filter by Christmas music
    Then the library lists public-domain Christmas pieces
    When I open the first library piece in Practice
    Then Practice defaults to Unrated with an optional Play Rated button for unseen pieces
    When I simulate a "good" rated sight-reading performance
    And I return to the Music Library and filter by Played
    Then the played piece shows a Played badge

  Scenario: Chord Reading (Fake Book) renders chord symbols and grades broken-chord voicings independently
    Given I open the PianoSightRead app on the Home screen
    When I open Chord Reading mode from the Home screen
    Then a Fake Book lead sheet renders an SVG chart
    When I simulate a broken-chord Fake Book run
    Then the Chord Reading review displays melody and chord accuracy pills

  Scenario: Unwanted wrong notes render as red dots directly on the sheet music SVG
    Given I open the PianoSightRead app
    When I simulate a "struggling" rated sight-reading performance
    Then the review drawer displays pitch, rhythm, and updated rating
    And unwanted extra notes are drawn as red dots directly on the sheet music SVG
