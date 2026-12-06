Feature: Rust WASM engine integration
  As a pianist running PianoSightRead
  I want the frontend to communicate with the local Rust WASM core engine
  So that sight-reading logic runs offline with zero external services

  Scenario: Loading the app initializes the Rust WASM engine
    Given I open the PianoSightRead app
    Then the engine status badge shows "sightread-engine"
    And the displayed grade band is "Grade 3"

  Scenario: Adjusting the rating updates the displayed grade band via Rust WASM
    Given I open the PianoSightRead app
    When I set the rating slider to 1800
    Then the displayed grade band is "Grade 7"
